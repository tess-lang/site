//! Minimal native CLI for translating SPIR-V binaries to WebGL2 GLSL ES 300 or WGSL
//! at static-site build time without Node.js.
//!
//! Usage:
//!   naga-spv glsl <vertex|fragment|compute> <entry_point> <input.spv>
//!   naga-spv wgsl <input.spv>

use std::env;
use std::fs;
use std::process;

use naga::back::{glsl, wgsl};
use naga::front::spv;
use naga::valid::{Capabilities, ValidationFlags, Validator};

fn parse_and_validate(bytes: &[u8]) -> Result<(naga::Module, naga::valid::ModuleInfo), String> {
    let opts = spv::Options {
        adjust_coordinate_space: false,
        strict_capabilities: false,
        block_ctx_dump_prefix: None,
    };
    let module = spv::parse_u8_slice(bytes, &opts)
        .map_err(|e| format!("SPIR-V parse error: {e:?}"))?;
    let mut validator = Validator::new(ValidationFlags::all(), Capabilities::all());
    let info = validator
        .validate(&module)
        .map_err(|e| format!("Naga validation error: {e}"))?;
    Ok((module, info))
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.is_empty() {
        eprintln!("Usage: naga-spv <glsl <vertex|fragment|compute> <entry> <in.spv> | wgsl <in.spv>>");
        process::exit(2);
    }

    match args[0].as_str() {
        "wgsl" if args.len() == 2 => {
            let bytes = fs::read(&args[1]).unwrap_or_else(|e| {
                eprintln!("naga-spv: failed to read '{}': {e}", args[1]);
                process::exit(1);
            });
            let (module, info) = parse_and_validate(&bytes).unwrap_or_else(|e| {
                eprintln!("naga-spv: {e}");
                process::exit(1);
            });
            let out = wgsl::write_string(&module, &info, wgsl::WriterFlags::empty()).unwrap_or_else(|e| {
                eprintln!("naga-spv: WGSL write error: {e}");
                process::exit(1);
            });
            print!("{out}");
        }
        "glsl" if args.len() == 4 => {
            let shader_stage = match args[1].as_str() {
                "vertex" => naga::ShaderStage::Vertex,
                "fragment" => naga::ShaderStage::Fragment,
                "compute" => naga::ShaderStage::Compute,
                other => {
                    eprintln!("naga-spv: unknown shader stage '{other}'");
                    process::exit(2);
                }
            };
            let entry_point = args[2].clone();
            let bytes = fs::read(&args[3]).unwrap_or_else(|e| {
                eprintln!("naga-spv: failed to read '{}': {e}", args[3]);
                process::exit(1);
            });
            let (module, info) = parse_and_validate(&bytes).unwrap_or_else(|e| {
                eprintln!("naga-spv: {e}");
                process::exit(1);
            });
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
                entry_point,
                multiview: None,
            };
            let mut writer = glsl::Writer::new(
                &mut out,
                &module,
                &info,
                &glsl_opts,
                &pipeline_opts,
                naga::proc::BoundsCheckPolicies::default(),
            )
            .unwrap_or_else(|e| {
                eprintln!("naga-spv: GLSL writer init error: {e}");
                process::exit(1);
            });
            if let Err(e) = writer.write() {
                eprintln!("naga-spv: GLSL write error: {e}");
                process::exit(1);
            }
            print!("{out}");
        }
        _ => {
            eprintln!("Usage: naga-spv <glsl <vertex|fragment|compute> <entry> <in.spv> | wgsl <in.spv>>");
            process::exit(2);
        }
    }
}
