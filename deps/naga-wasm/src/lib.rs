//! Minimal WebAssembly bridge exposing `naga` SPIR-V validation and translation
//! to WGSL (WebGPU) and GLSL ES 300 (WebGL2 fallback) for the Tess Playground.

use std::cell::RefCell;

use naga::back::{glsl, wgsl};
use naga::front::spv;
use naga::valid::{Capabilities, ValidationFlags, Validator};

thread_local! {
    static RESULT_BUF: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static ERROR_BUF: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

fn set_result(bytes: Vec<u8>) {
    RESULT_BUF.with(|b| *b.borrow_mut() = bytes);
    ERROR_BUF.with(|b| b.borrow_mut().clear());
}

fn set_error(msg: impl Into<String>) {
    RESULT_BUF.with(|b| b.borrow_mut().clear());
    ERROR_BUF.with(|b| *b.borrow_mut() = msg.into().into_bytes());
}

#[no_mangle]
pub extern "C" fn naga_alloc(len: usize) -> *mut u8 {
    let mut buf = Vec::<u8>::with_capacity(len);
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

#[no_mangle]
pub unsafe extern "C" fn naga_free(ptr: *mut u8, len: usize) {
    if !ptr.is_null() && len > 0 {
        let _ = Vec::from_raw_parts(ptr, 0, len);
    }
}

#[no_mangle]
pub extern "C" fn naga_result_ptr() -> *const u8 {
    RESULT_BUF.with(|b| b.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn naga_result_len() -> usize {
    RESULT_BUF.with(|b| b.borrow().len())
}

#[no_mangle]
pub extern "C" fn naga_error_ptr() -> *const u8 {
    ERROR_BUF.with(|b| b.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn naga_error_len() -> usize {
    ERROR_BUF.with(|b| b.borrow().len())
}

fn parse_and_validate_spv(bytes: &[u8]) -> Result<(naga::Module, naga::valid::ModuleInfo), String> {
    let opts = spv::Options {
        adjust_coordinate_space: false,
        strict_capabilities: false,
        block_ctx_dump_prefix: None,
    };
    let module = spv::parse_u8_slice(bytes, &opts).map_err(|e| format!("SPIR-V parse error: {e:?}"))?;
    let mut validator = Validator::new(ValidationFlags::all(), Capabilities::all());
    let info = validator
        .validate(&module)
        .map_err(|e| format!("Naga validation error: {e}"))?;
    Ok((module, info))
}

/// Validates a SPIR-V binary and translates it to WGSL.
/// Returns 0 on success (WGSL in result buffer), 1 on error (message in error buffer).
#[no_mangle]
pub unsafe extern "C" fn naga_spv_to_wgsl(ptr: *const u8, len: usize) -> u32 {
    if ptr.is_null() || len == 0 {
        set_error("empty SPIR-V input");
        return 1;
    }
    let bytes = std::slice::from_raw_parts(ptr, len);
    let (module, info) = match parse_and_validate_spv(bytes) {
        Ok(v) => v,
        Err(e) => {
            set_error(e);
            return 1;
        }
    };
    match wgsl::write_string(&module, &info, wgsl::WriterFlags::empty()) {
        Ok(out) => {
            set_result(out.into_bytes());
            0
        }
        Err(e) => {
            set_error(format!("WGSL write error: {e}"));
            1
        }
    }
}

/// Validates a SPIR-V binary and translates a specific entry point to GLSL ES 300 (WebGL2).
/// `stage`: 0 = vertex, 1 = fragment, 2 = compute.
#[no_mangle]
pub unsafe extern "C" fn naga_spv_to_glsl(
    ptr: *const u8,
    len: usize,
    stage: u32,
    entry_ptr: *const u8,
    entry_len: usize,
) -> u32 {
    if ptr.is_null() || len == 0 {
        set_error("empty SPIR-V input");
        return 1;
    }
    let bytes = std::slice::from_raw_parts(ptr, len);
    let entry_name = if !entry_ptr.is_null() && entry_len > 0 {
        let es = std::slice::from_raw_parts(entry_ptr, entry_len);
        std::str::from_utf8(es).unwrap_or("main").to_string()
    } else {
        "main".to_string()
    };
    let shader_stage = match stage {
        0 => naga::ShaderStage::Vertex,
        1 => naga::ShaderStage::Fragment,
        2 => naga::ShaderStage::Compute,
        _ => {
            set_error("invalid shader stage");
            return 1;
        }
    };
    let (module, info) = match parse_and_validate_spv(bytes) {
        Ok(v) => v,
        Err(e) => {
            set_error(e);
            return 1;
        }
    };

    let mut out = String::new();
    let glsl_opts = glsl::Options {
        version: glsl::Version::Embedded {
            version: 300,
            is_webgl: true,
        },
        writer_flags: glsl::WriterFlags::ADJUST_COORDINATE_SPACE,
        ..Default::default()
    };
    let pipeline_opts = glsl::PipelineOptions {
        shader_stage,
        entry_point: entry_name,
        multiview: None,
    };
    let mut writer = match glsl::Writer::new(
        &mut out,
        &module,
        &info,
        &glsl_opts,
        &pipeline_opts,
        naga::proc::BoundsCheckPolicies::default(),
    ) {
        Ok(w) => w,
        Err(e) => {
            set_error(format!("GLSL writer init error: {e}"));
            return 1;
        }
    };
    if let Err(e) = writer.write() {
        set_error(format!("GLSL write error: {e}"));
        return 1;
    }
    set_result(out.into_bytes());
    0
}
