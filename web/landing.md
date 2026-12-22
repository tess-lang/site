<strong class="brand-lead">Tess</strong> is a systems programming language with staged compile-time evaluation,
capability-based memory regions, orphan-free interfaces, and algebraic effects.
There is no garbage collector and no borrow checker.

The compiler is self-hosted and bootstraps from a single portable C11 seed using only `cc` and `xz`.

Currently, Tess supports compilation to native x86_64 and aarch64 (via its
self-hosted SSA backend `granite` or C11), multi-memory WebAssembly, and SPIR-V 1.6 shaders.

The ecosystem also includes `base` (freestanding standard library with deterministic math and Unicode 18.0.0), `grout` (portable Layer 2 ECS/mod/hot-reload app kit), [`slate`](./docs/slate/) (standalone BiDi/OpenType immediate-mode UI framework with a [live WebGPU/WebGL2 browser demo](./docs/slate/demo/)), and `mosaic` (bindless Vulkan 1.3 engine).

The toolchain also includes a Wasmtime REPL and script runner, a native
continuation-aware debugger (`tess debug` + DAP), and a pure-Tess build
system, binding generator, markdown documentation generator, formatter, and LSP server.

> This is a personal project built primarily for my own game development work.
>
> I began this endeavor in summer of 2017, and it has finally reached a point of
> functionality I consider viable for general use thanks to [AI](./ai-usage/)-accelerated workflows.
>
> Tess is open source and bug reports, ideas, and contributions are welcome, but
> users should not expect a polished product with a release cadence or support
> schedule. Agent-authored contributions will not be accepted.

## First Look

Bindings are immutable; mutable storage is created explicitly with `local` or
`shared` and lives in a static region. Functions declare what memory they read
or write via `/mem/Read` and `/mem/Write` capabilities, and scoped `:'Name`
blocks discharge those capabilities on exit while statically preventing local
pointers from escaping. Every example on this page compiles and runs in the
browser Playground.

```tess title=regions_and_slices.tess output
addInto = fun dst: ptr $R slice I32, src: ptr R slice I32 -> ()
    with [/mem/ReadWrite R].
        i = local USize 0
        while i < dst.len, i < src.len.
            dst[i] <- dst[i] + src[i]
            i <- i + 1

sumSlice = fun xs: ptr $R slice I32 -> I32 with [/mem/Read R].
    total = local I32 0
    while x in xs.
        total <- total + x
    total

public main = fun () -> () with /ctrl/BuiltinEffects.
    total = :'Scratch do
        scores: array 4 I32 = local [10, 20, 12, 8]
        ;; `dst` and `src` overlap and alias `scores` in region `'Scratch`
        dst = scores[1 ..< 4]
        src = scores[0 ..< 3]
        addInto dst src
        sumSlice scores[0 ..< 4]

    /io/stdout.print "total = "
    /io/stdout.printlnVal total
```

Notice that `scores` needs no unique-ownership annotations to be sliced or
mutated: pointers and slices may alias freely within a region as long as the
caller holds the required `/mem/Read` or `/mem/Write` capability. Writing `$R`
inline binds the region parameter at its first occurrence, and subsequent types
and `with [...]` clauses reuse bare `R`.

## Effects and Control Flow

Effects in Tess are first-class interfaces stratified by runtime cost. Pure
capability effects like `/mem/Read` and `/mem/Write` erase completely.
Tail-resumptive handlers like `State` pass handler evidence directly with no
heap allocation. Aborting effects like `/ctrl/Reject` and `/ctrl/Err` lower to
WebAssembly exception handling, status-return unwinding with a cold thread-local
sideband on native targets, or caught-only `Private`-state unwinding on SPIR-V
shaders, running active `defer` and `unwind defer` cleanups in reverse order.
One-shot `/ctrl/Cont` handlers compile to native fibers or WasmFX.

```tess title=effects_and_defer.tess output
State = effect T: Type.
    get : fun () -> T
    put : fun v: T -> ()

accumulate = fun xs: ptr $R slice I32 -> I32
    with [/mem/Read R, State I32, /ctrl/Reject, /host/Interop].
        defer /io/stdout.println "pass done"
        unwind defer /io/stdout.println "aborted on negative input"
        while x in xs.
            when x < 0. unwind ()
            (State I32).put ((State I32).get () + x)
        (State I32).get ()

run = fun xs: ptr $R slice I32 -> I32
    with [/mem/Read R, /host/Interop].
        acc = local I32 0
        do accumulate xs where
            (State I32).get () => acc
            (State I32).put v => acc <- v
            /ctrl/Unwind _ => -1

public main = fun () -> () with /ctrl/BuiltinEffects.
    good: array 3 I32 = local [10, 20, 12]
    bad: array 3 I32 = local [10, -5, 12]
    a = run good[0 ..< 3]
    b = run bad[0 ..< 3]
    /io/stdout.print "good = "
    /io/stdout.printlnVal a
    /io/stdout.print "bad = "
    /io/stdout.printlnVal b
```

## Interfaces and Pattern Extractors

Interfaces are first-class compile-time values resolved lexically through `use`,
`where`, or associated `newtype ... with` blocks. Because resolution is scoped
rather than global, there are no orphan rules and calls monomorphize statically.

```tess title=meters_newtype.tess output
Meters = newtype F32 with
    scale = fun self: Self, k: F32 -> Self.
        Self (F32 self * k)

    instance /ops/Add Self.
        add = fun a: Self, b: Self -> Self.
            Self (F32 a + F32 b)

addTwice = fun x: (S: impl /ops/Add) -> (/ops/Add S).Result.
    x + x

public main = fun () -> () with /ctrl/BuiltinEffects.
    dist = (Meters 12.5).scale 2.0
    doubled = addTwice dist
    /io/stdout.print "meters = "
    /io/stdout.printlnVal (F32 doubled)
```

Pattern matching supports user-defined `patt` extractors, which are regular
functions returning an optional payload and compose directly inside `match` arms
and `is` guards.

```tess title=extractors.tess output
Even = patt x: I32 -> opt I32.
    if (x / 2) * 2 == x. x / 2 else null

DivBy = fun d: I32 -> (patt I32 -> I32).
    patt x: I32 -> opt I32.
        if (x / d) * d == x. x / d else null

classify = fun n: I32 -> I32.
    match n.
        Even (DivBy 3 q) => q * 10
        Even h => h
        _ => -1

public main = fun () -> () with /ctrl/BuiltinEffects.
    /io/stdout.print "classify 18 = "
    /io/stdout.printlnVal (classify 18)
```

## One Language for Host, Wasm, and GPU

The compiler lowers a shared typed MIR to three backend families: native
executables via its self-hosted SSA backend (`granite`) or C11, freestanding
multi-memory WebAssembly (used for hot-reloadable engine plugins and for this
site's browser Playground), and SPIR-V 1.6 shaders for Vulkan and WebGPU. Shader stages reuse the same region
and effect system to declare uniform, input, and output storage access. The
preview below is compiled from this snippet to SPIR-V at build time; open it in
the Playground to edit it or inspect the emitted SPIR-V and WGSL.

```tess title=wave_shader.tess preview
Uniforms = struct [/attr/std140] {
    .time: F32
    .pad: F32
    .resolution: vec 2 F32
}

uniforms = shared 'Uniform [/attr/binding 0 0] Uniforms
frag_coord = shared 'Input [/attr/builtin .fragCoord] (vec 4 F32)
out_color = shared 'Output [/attr/location 0] (vec 4 F32)

public fragMain = fun () -> ()
    with [/attr/stage .fragment, /mem/Read 'Uniform, /mem/Read 'Input, /mem/Write 'Output].
        u: Uniforms = uniforms
        fc: vec 4 F32 = frag_coord
        uv = /math/vec2 (fc[0] / u.resolution[0]) (fc[1] / u.resolution[1])
        c = /math/sin (uv[0] * F32 6.28318 + u.time) * F32 0.5 + F32 0.5
        out_color <- /math/vec4 c uv[1] (F32 0.5) (F32 1.0)
```
