--          _
--  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
-- / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
-- \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
--    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)

-- qjsx build (desktop).
--   premake5 gmake --cc=gcc --shell=posix
--   make -C build config=release        (or config=debug, config=profile)
--
-- Configurations:
--   Debug     no optimization, debug info, asserts (JS_FreeRuntime checks for leaks)
--   Release   optimized, no debug info, symbols stripped: what is delivered
--   Profile   the code of Release with its debug info, for tools/profile/profile.sh
--             (addr2line turns the sampled addresses into function names)
--
-- Projects:
--   qjsx-engine         the engine (engine/qjsx: QuickJS split and modified for qjsx), static library
--   qjsx-engine-target  the same without compiler (no eval), like on the targets
--   qjsx                the host tool
--   qjsx-tests          qjsx + the native test modules (tests/native)
--   qjsx-target         qjsx without the compiler module, linked with qjsx-engine-target
--
-- Cross build for a Linux board (2026-11-18, first the STM32MP157-DK2):
--   premake5 gmake --cc=gcc --shell=posix --cross=linux-arm
--   make -C build-linux-arm config=release qjsx
-- gives bin/linux-arm/<config>/qjsx, a static executable for 32-bit Arm
-- Linux (armhf), built by the Arm GNU Toolchain arm-none-linux-gnueabihf of
-- C:\tools\arm-linux. Its own build/ and bin/ folders: the Windows build is
-- not touched. No stdlib.qjslib is made after the link (that step runs the
-- tool just linked, which cannot run on the PC): the board runs packages
-- built on the PC.
--
-- Folders: engine/ (QuickJS), common/ (portable code, also built for the
-- ESP: jsbind, runtime, agent), host/ (the desktop tool only).
-- Headers are included by their name alone: every folder below is in the
-- include path, and no two headers share a name.

local QJSX = "engine/qjsx"
local QUICKJS_VERSION = io.readfile(QJSX .. "/VERSION"):gsub("%s+", "")
local EMBED_TOOL = path.getabsolute("tools/embed-js.lua")
local EMBED_BYTES_TOOL = path.getabsolute("tools/embed-bytes.lua")
local EMBED_TWIN_UI_TOOL = path.getabsolute("tools/embed-twin-ui.lua")
local TWIN_UI = path.getabsolute("host/twin/ui")

-- What the embedded page of the twin depends on: its tool, its sources and
-- its build (dist/), but dist/sources.crc32, which "npm run build" removes
-- (x4js empties dist/). A file added there needs premake again.
local TWIN_UI_INPUTS = table.join(
    { EMBED_TWIN_UI_TOOL, TWIN_UI .. "/package.json", TWIN_UI .. "/tsconfig.json" },
    os.matchfiles(TWIN_UI .. "/src/**"),
    os.matchfiles(TWIN_UI .. "/dist/**"))
TWIN_UI_INPUTS = table.filter(TWIN_UI_INPUTS, function(file)
    return path.getname(file) ~= "sources.crc32"
end)

-- The TypeScript declarations of the JS API, one next to each module
-- (TYPING_FILES of tools/embed-types.lua), embedded as the module
-- "qjsx:types". A .d.ts added needs premake again.
local EMBED_TYPES_TOOL = path.getabsolute("tools/embed-types.lua")
local TYPES_INPUTS = table.join(
    { EMBED_TYPES_TOOL },
    os.matchfiles("common/runtime/modules/*.d.ts"),
    os.matchfiles("common/device/*.d.ts"),
    os.matchfiles("common/draw/*.d.ts"),
    os.matchfiles("host/modules/*.d.ts"),
    os.matchfiles("lib/stdlib/src/*.d.ts"),
    os.matchfiles("lib/stdlib/src/*/*.d.ts"))
TYPES_INPUTS = table.translate(TYPES_INPUTS, function(file)
    return path.getabsolute(file)
end)

-- The cross builds: their name -> the system and the compiler (prefix of gcc)
newoption {
    trigger = "cross",
    value = "TARGET",
    description = "Build the tool for another system",
    allowed = {
        { "linux-arm", "32-bit Arm Linux (armhf), static: arm-none-linux-gnueabihf of C:/tools/arm-linux" },
        { "linux-arm64", "64-bit Arm Linux (aarch64): aarch64-linux-gnu of the build machine" },
    },
}
local CROSS = _OPTIONS["cross"]

-- 'static' links the C library in as well: a board whose C library is older
-- than the build machine's then runs the executable anyway. The 64-bit Linux
-- systems aimed at are recent enough for the C library of the machine that
-- builds (the release flow builds them in an Ubuntu 22.04 container), and a
-- static C library would cost the name resolution of the system (getaddrinfo
-- reads no NSS when it is linked in).
local CROSS_COMPILERS = {
    ["linux-arm"] = { system = "linux", prefix = "C:/tools/arm-linux/bin/arm-none-linux-gnueabihf-", static = true },
    ["linux-arm64"] = { system = "linux", prefix = "aarch64-linux-gnu-" },
}

-- Another compiler than the one of this machine: QJSX_CROSS_PREFIX holds the
-- prefix to use, so that a build machine with the compiler of its own system
-- (the release flow, where it is "arm-linux-gnueabihf-") needs no change here.
if CROSS ~= nil and os.getenv("QJSX_CROSS_PREFIX") ~= nil then
    CROSS_COMPILERS[CROSS].prefix = os.getenv("QJSX_CROSS_PREFIX")
end

-- Measure (temporary): every executed opcode and pair of opcodes counted by
-- the interpreter (engine define QJSX_OPCODE_STATS, global __opcodeStats()).
-- Built in folders of its own, so that the usual executables stay as they are:
--   premake5 gmake --cc=gcc --shell=posix --opcode-stats
--   make -C build/stats config=release   (executables in bin/stats/Release)
newoption {
    trigger = "opcode-stats",
    description = "Measure build: count the opcodes executed (build/stats, bin/stats)",
}
local OPCODE_STATS = _OPTIONS["opcode-stats"] ~= nil

-- Measure (temporary): where the JS thread is in the native code, sampled
-- (QJSX_NATIVE_PROFILER, globals __nativeProfileStart / __nativeProfileStop,
-- host/platform/native_profiler_host.cpp, Windows only). Folders of its own;
-- the Profile configuration keeps the debug info addr2line needs:
--   premake5 gmake --cc=gcc --shell=posix --native-profiler
--   make -C build/profiler config=profile   (bin/profiler/Profile)
newoption {
    trigger = "native-profiler",
    description = "Measure build: sample the native code of the JS thread (build/profiler, bin/profiler)",
}
local NATIVE_PROFILER = _OPTIONS["native-profiler"] ~= nil

workspace "qjsx"
    configurations { "Debug", "Release", "Profile" }
    if OPCODE_STATS then
        location "build/stats"
        targetdir "bin/stats/%{cfg.buildcfg}"
        objdir "build/stats/obj/%{prj.name}/%{cfg.buildcfg}"
        defines { "QJSX_OPCODE_STATS" }
    elseif NATIVE_PROFILER then
        location "build/profiler"
        targetdir "bin/profiler/%{cfg.buildcfg}"
        objdir "build/profiler/obj/%{prj.name}/%{cfg.buildcfg}"
        defines { "QJSX_NATIVE_PROFILER" }
    elseif CROSS == nil then
        location "build"
        targetdir "bin/%{cfg.buildcfg}"
        objdir "build/obj/%{prj.name}/%{cfg.buildcfg}"
    else
        -- folders of their own, and the system and the compiler of the target
        location("build-" .. CROSS)
        targetdir("bin/" .. CROSS .. "/%{cfg.buildcfg}")
        objdir("build-" .. CROSS .. "/obj/%{prj.name}/%{cfg.buildcfg}")
        system(CROSS_COMPILERS[CROSS].system)
        gccprefix(CROSS_COMPILERS[CROSS].prefix)

        -- the whole C library in, for a target that has an older one
        if CROSS_COMPILERS[CROSS].static then
            linkoptions { "-static" }
        end
    end

    -- On Windows the executables are static too: MinGW's runtime (libgcc,
    -- libstdc++, winpthread) is linked in, else they would need its three
    -- DLLs, which a PC without MinGW does not have.
    filter "system:windows"
        linkoptions { "-static" }

    -- On Linux the C++ runtime is linked in: a machine without the same gcc
    -- has neither libstdc++ nor libgcc_s of that version. Its C library stays
    -- dynamic, so that the name resolution of the system keeps working; a
    -- build with 'static' above links that one in too.
    filter "system:linux"
        linkoptions { "-static-libstdc++", "-static-libgcc" }

    filter "configurations:Debug"
        defines { "DEBUG" }
        symbols "On"
        optimize "Off"

    filter "configurations:Release"
        defines { "NDEBUG" }
        symbols "Off"
        optimize "Speed"
        linkoptions { "-s" }

    filter "configurations:Profile"
        defines { "NDEBUG" }
        symbols "On"
        optimize "Speed"

    filter {}

-- The engine as a static library. 'withCompiler' false: no compiler/ (no
-- eval), like the targets (ESP32, RP2350), which get their code as bytecode.
local function engineLibrary(name, withCompiler)
    project(name)
        kind "StaticLib"
        language "C"
        cdialect "gnu11"
        includedirs { QJSX }
        defines { "_GNU_SOURCE", 'CONFIG_VERSION="' .. QUICKJS_VERSION .. '"' }
        buildoptions { "-fwrapv", "-Wall", "-Wno-array-bounds", "-Wno-format-truncation", "-Wno-infinite-recursion" }
        files {
            QJSX .. "/core/*.c",
            QJSX .. "/bytecode/*.c",
            QJSX .. "/builtins/*.c",
            QJSX .. "/cutils.c",
            QJSX .. "/dtoa.c",
            QJSX .. "/libregexp.c",
            QJSX .. "/libunicode.c",
        }
        if withCompiler then
            files { QJSX .. "/compiler/*.c" }
        else
            defines { "QJSX_NO_COMPILER" }
        end
        filter "system:windows"
            defines { "__USE_MINGW_ANSI_STDIO" }
        filter {}
end

engineLibrary("qjsx-engine", true)
engineLibrary("qjsx-engine-target", false)

-- 'engine': the engine library linked; 'excludedFiles': sources left out.
local function hostApplication(name, engine, extraFiles, excludedFiles, extraDefines)
    project(name)
        kind "ConsoleApp"
        language "C++"
        cppdialect "C++17"
        includedirs {
            QJSX,
            "common/jsbind",
            "common/runtime",
            "common/runtime/modules",
            "common/agent",
            "common/board",
            "common/hal",
            "common/device",
            "common/draw",
            "host",
            "host/modules",
            "host/platform",
            "host/twin/sim",
        }
        defines { 'CONFIG_VERSION="' .. QUICKJS_VERSION .. '"' }
        -- the sampling profiler of the agent ("qjsx profile"): on the PC
        -- always (desktop agent, twin); a firmware asks for it
        -- (idf.py -DQJSX_PROFILER=ON)
        defines { "QJSX_PROFILER" }
        -- the display built into a board (board_screen.h): the twin plays
        -- it (host/twin/sim/twin_screen.cpp); none elsewhere
        defines { "QJSX_HAS_SCREEN=1" }
        defines(extraDefines)
        buildoptions { "-fno-exceptions", "-fno-rtti", "-Wall" }
        files {
            "common/jsbind/*.h",
            "common/runtime/*.h",
            "common/runtime/*.cpp",
            "common/runtime/modules/*.h",
            "common/runtime/modules/*.cpp",
            "common/agent/*.h",
            "common/agent/*.cpp",
            "common/board/*.h",
            "common/hal/*.h",
            "common/device/*.h",
            "common/device/*.cpp",
            -- sys/draw: registered only in a twin whose board lists it
            -- (host/agent_command.cpp)
            "common/draw/*.h",
            "common/draw/*.cpp",
            "host/*.h",
            "host/*.cpp",
            "host/modules/*.h",
            "host/modules/*.cpp",
            "host/platform/*.h",
            "host/platform/*.cpp",
            "host/twin/sim/*.h",
            "host/twin/sim/*.cpp",
            "host/js/*.js",
            "host/twin/js/*.js",
            "host/twin/api/twin.js",
            "host/twin/parts/*/model.js",
            "host/twin/ui/x4.config.json",
            "lib/stdlib/src/*.js",
            "lib/stdlib/src/*/*.js",
            "lib/stdlib/src/*/*.bin",
            "common/runtime/modules/globals.d.ts",
        }
        files(extraFiles)
        removefiles(excludedFiles)
        links { engine }

        -- The JS modules of the tool (host/js/name.js) are embedded in the
        -- executable as the modules "qjsx:name".
        filter "files:host/js/*.js"
            buildmessage "embedding %{file.name}"
            buildcommands {
                'premake5 --file="' .. EMBED_TOOL .. '" embed-js --input="%{file.abspath}"'
                    .. ' --output="%{cfg.objdir}/%{file.basename}.js.cpp" --name="qjsx:%{file.basename}"',
            }
            buildoutputs { "%{cfg.objdir}/%{file.basename}.js.cpp" }
            buildinputs { EMBED_TOOL }   -- regenerate when the tool changes
            compilebuildoutputs "On"

        -- The JS modules of the digital twin (host/twin/js/name.js) are
        -- embedded as "qjsx:twin/name".
        filter "files:host/twin/js/*.js"
            buildmessage "embedding twin/%{file.name}"
            buildcommands {
                'premake5 --file="' .. EMBED_TOOL .. '" embed-js --input="%{file.abspath}"'
                    .. ' --output="%{cfg.objdir}/twin-%{file.basename}.js.cpp" --name="qjsx:twin/%{file.basename}"',
            }
            buildoutputs { "%{cfg.objdir}/twin-%{file.basename}.js.cpp" }
            buildinputs { EMBED_TOOL }   -- regenerate when the tool changes
            compilebuildoutputs "On"

        -- The public API of the models of the twin's parts (host/twin/api/twin.js):
        -- "qjsx:twin".
        filter "files:host/twin/api/twin.js"
            buildmessage "embedding qjsx:twin"
            buildcommands {
                'premake5 --file="' .. EMBED_TOOL .. '" embed-js --input="%{file.abspath}"'
                    .. ' --output="%{cfg.objdir}/twin-api.js.cpp" --name="qjsx:twin"',
            }
            buildoutputs { "%{cfg.objdir}/twin-api.js.cpp" }
            buildinputs { EMBED_TOOL }
            compilebuildoutputs "On"

        -- The models of the parts of qjsx (host/twin/parts/<model>/model.js):
        -- "qjsx:twin/parts/<model>", the name of their folder.
        filter "files:host/twin/parts/*/model.js"
            buildmessage "embedding twin/parts/%{path.getname(file.directory)}"
            buildcommands {
                'premake5 --file="' .. EMBED_TOOL .. '" embed-js --input="%{file.abspath}"'
                    .. ' --output="%{cfg.objdir}/twin-part-%{path.getname(file.directory)}.js.cpp"'
                    .. ' --name="qjsx:twin/parts/%{path.getname(file.directory)}"',
            }
            buildoutputs { "%{cfg.objdir}/twin-part-%{path.getname(file.directory)}.js.cpp" }
            buildinputs { EMBED_TOOL }
            compilebuildoutputs "On"

        -- The web page of the twin (host/twin/ui, an x4js project), built
        -- again when its sources changed and Node is there, embedded as a
        -- zip archive (twin::uiArchive). The rule hangs on its config file.
        filter "files:host/twin/ui/x4.config.json"
            buildmessage "embedding the twin's page"
            buildcommands {
                'premake5 --file="' .. EMBED_TWIN_UI_TOOL .. '" embed-twin-ui --input="' .. TWIN_UI .. '"'
                    .. ' --output="%{cfg.objdir}/twin-ui.cpp"',
            }
            buildoutputs { "%{cfg.objdir}/twin-ui.cpp" }
            buildinputs(TWIN_UI_INPUTS)
            compilebuildoutputs "On"

        -- The modules of the standard library (lib/stdlib/src/name.js) are
        -- embedded too, as "stdlib/name": the tool needs them for its own
        -- commands and for "qjsx run script.js". A program built by "qjsx
        -- build" gets them from stdlib.qjslib instead (see below).
        filter "files:lib/stdlib/src/*.js"
            buildmessage "embedding stdlib/%{file.name}"
            buildcommands {
                'premake5 --file="' .. EMBED_TOOL .. '" embed-js --input="%{file.abspath}"'
                    .. ' --output="%{cfg.objdir}/stdlib-%{file.basename}.js.cpp" --name="stdlib/%{file.basename}"',
            }
            buildoutputs { "%{cfg.objdir}/stdlib-%{file.basename}.js.cpp" }
            buildinputs { EMBED_TOOL }   -- regenerate when the tool changes
            compilebuildoutputs "On"

        -- Those of a folder of the standard library
        -- (lib/stdlib/src/<folder>/name.js), as "stdlib/<folder>/name"
        -- ("stdlib/fonts/inter16").
        filter "files:lib/stdlib/src/*/*.js"
            buildmessage "embedding stdlib/%{path.getname(file.directory)}/%{file.name}"
            buildcommands {
                'premake5 --file="' .. EMBED_TOOL .. '" embed-js --input="%{file.abspath}"'
                    .. ' --output="%{cfg.objdir}/stdlib-%{path.getname(file.directory)}-%{file.basename}.js.cpp"'
                    .. ' --name="stdlib/%{path.getname(file.directory)}/%{file.basename}"',
            }
            buildoutputs { "%{cfg.objdir}/stdlib-%{path.getname(file.directory)}-%{file.basename}.js.cpp" }
            buildinputs { EMBED_TOOL }
            compilebuildoutputs "On"

        -- The files they import as bytes (lib/stdlib/src/<folder>/name.bin),
        -- under the name the import gives them: "stdlib/<folder>/name.bin".
        filter "files:lib/stdlib/src/*/*.bin"
            buildmessage "embedding stdlib/%{path.getname(file.directory)}/%{file.name}"
            buildcommands {
                'premake5 --file="' .. EMBED_BYTES_TOOL .. '" embed-bytes --input="%{file.abspath}"'
                    .. ' --output="%{cfg.objdir}/stdlib-%{path.getname(file.directory)}-%{file.basename}.bin.cpp"'
                    .. ' --name="stdlib/%{path.getname(file.directory)}/%{file.name}"',
            }
            buildoutputs { "%{cfg.objdir}/stdlib-%{path.getname(file.directory)}-%{file.basename}.bin.cpp" }
            buildinputs { EMBED_BYTES_TOOL }
            compilebuildoutputs "On"

        -- The TypeScript declarations of the JS API (a .d.ts next to each
        -- module), embedded as "qjsx:types": "qjsx build" writes them in the
        -- project for VS Code. The rule hangs on the one of the globals; it
        -- depends on all.
        filter "files:common/runtime/modules/globals.d.ts"
            buildmessage "embedding the typings (qjsx:types)"
            buildcommands {
                'premake5 --file="' .. EMBED_TYPES_TOOL .. '" embed-types --input="' .. path.getabsolute(".") .. '"'
                    .. ' --output="%{cfg.objdir}/types.cpp"',
            }
            buildoutputs { "%{cfg.objdir}/types.cpp" }
            buildinputs(TYPES_INPUTS)
            compilebuildoutputs "On"
        filter {}
        filter "system:windows"
            links { "ws2_32", "bcrypt" }   -- bcrypt: BCryptGenRandom (platform::randomBytes)
        filter "system:not windows"
            links { "pthread", "m" }
        filter {}
end

hostApplication("qjsx", "qjsx-engine", {}, {}, {})
    -- The standard library is delivered as a file next to the executable
    -- (stdlib.qjslib): the tool just linked makes it from lib/stdlib. Every
    -- executable of the folder finds it there (qjsx-tests, qjsx-target).
    -- The board descriptions of the digital twin ("qjsx agent --board
    -- <name>") go next to it too, in boards/, and the flashers of "qjsx
    -- flash" (flashers/*.js, external JS files of the tool) in flashers/.
    -- These copies run when the executable is linked: after a change of a
    -- flasher alone, copy it by hand or link again.
    -- (a cross build only copies the boards and the flashers: its tool
    -- cannot run here)
    if CROSS == nil then
        postbuildmessage "making stdlib.qjslib, copying the boards and the flashers"
        postbuildcommands {
            '"%{cfg.buildtarget.abspath}" mklib "' .. path.getabsolute("lib/stdlib")
                .. '" --output "%{cfg.targetdir}/stdlib.qjslib"',
        }
    end
    postbuildcommands {
        'mkdir -p "%{cfg.targetdir}/boards"',
        'cp -f "' .. path.getabsolute("boards") .. '"/*.json "%{cfg.targetdir}/boards/"',
        'mkdir -p "%{cfg.targetdir}/flashers"',
        'cp -f "' .. path.getabsolute("flashers") .. '"/*.js "%{cfg.targetdir}/flashers/"',
    }

hostApplication("qjsx-tests", "qjsx-engine", { "tests/native/*.cpp" }, {}, { "QJSX_TESTS" })
    -- after qjsx: its stdlib.qjslib, and one build of the twin's page at a
    -- time (tools/embed-twin-ui.lua may run "npm run build")
    dependson { "qjsx" }
-- The tool linked with the engine without compiler: checks that everything
-- but the "compiler" module builds without it, and runs packages like a
-- target (tests/run-tests.sh). Its commands written in JS cannot run (they
-- are embedded as source).
hostApplication("qjsx-target", "qjsx-engine-target", {}, { "host/modules/compiler_module.cpp" }, { "QJSX_NO_COMPILER" })
    -- after qjsx: one build of the twin's page at a time
    dependson { "qjsx" }
