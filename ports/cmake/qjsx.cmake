#          _
#  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
# / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
# \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
#    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)

# What every device port builds (ESP32 with ESP-IDF, RP2350 with the pico-sdk,
# both CMake): the engine without its compiler (no eval on a device), the
# runtime, the agent and the debugger stub. The port adds its board
# (board.h), its platform (platform.h) and its entry point.
#
# Sets:
#   QJSX_ROOT              root of the repository
#   QJSX_QUICKJS_VERSION   engine/qjsx/VERSION
#   QJSX_ENGINE_SOURCES    the engine (C)
#   QJSX_COMMON_SOURCES    runtime, modules, agent (C++)
#   QJSX_FREERTOS_SOURCES  the FreeRTOS part of platform.h, shared by the ports
#   QJSX_NEWLIB_COMPAT_DIR, QJSX_NEWLIB_COMPAT_SOURCES  the POSIX functions the
#                          newlib of the Arm toolchain lacks (RP2350, i.MX RT1062)
#   QJSX_FREERTOS_GPIO_SOURCES  the watch of changing pins, shared by the FreeRTOS
#                          ports that implement common/hal/hal_gpio.h
#   QJSX_DEVICE_BOARD_SOURCES the module device/board (board.h, restart.h): every port
#   QJSX_DEVICE_GPIO_SOURCES  the module device/gpio: add it when the port
#                          implements common/hal/hal_gpio.h (and register it)
#   QJSX_DEVICE_RMT_SOURCES   the module device/rmt (common/hal/hal_rmt.h)
#   QJSX_DEVICE_USB_SOURCES   the module device/usb (common/hal/hal_usb.h)
#   QJSX_DEVICE_I2C_SOURCES   the module device/i2c (common/hal/hal_i2c.h)
#   QJSX_DEVICE_SPI_SOURCES   the module device/spi (common/hal/hal_spi.h)
#   QJSX_DEVICE_ADC_SOURCES   the module device/adc (common/hal/hal_adc.h)
#   QJSX_DEVICE_PWM_SOURCES   the module device/pwm (common/hal/hal_pwm.h)
#   QJSX_DEVICE_DAC_SOURCES   the module device/dac (common/hal/hal_dac.h: only the
#                             chips with a DAC)
#   QJSX_DEVICE_SERIAL_SOURCES the module device/serial (common/hal/hal_serial.h:
#                             the port gives its driver, hal::serial::boardDriver)
#   QJSX_INCLUDE_DIRS      every source folder (headers are included by name)
#   QJSX_DEFINES           for every source
#   QJSX_SMALL_HEAP_DEFINES  more of them, for a board whose JS heap is small
#   QJSX_ENGINE_OPTIONS    compile options of the engine sources

get_filename_component(QJSX_ROOT "${CMAKE_CURRENT_LIST_DIR}/../.." ABSOLUTE)

file(READ "${QJSX_ROOT}/engine/qjsx/VERSION" QJSX_QUICKJS_VERSION)
string(STRIP "${QJSX_QUICKJS_VERSION}" QJSX_QUICKJS_VERSION)

# the engine, as the premake project qjsx-engine-target: no compiler/
file(GLOB QJSX_ENGINE_SOURCES
    "${QJSX_ROOT}/engine/qjsx/core/*.c"
    "${QJSX_ROOT}/engine/qjsx/bytecode/*.c"
    "${QJSX_ROOT}/engine/qjsx/builtins/*.c")
list(APPEND QJSX_ENGINE_SOURCES
    "${QJSX_ROOT}/engine/qjsx/cutils.c"
    "${QJSX_ROOT}/engine/qjsx/dtoa.c"
    "${QJSX_ROOT}/engine/qjsx/libregexp.c"
    "${QJSX_ROOT}/engine/qjsx/libunicode.c")

# the portable C++ code (common/), as on the desktop
file(GLOB QJSX_COMMON_SOURCES
    "${QJSX_ROOT}/common/runtime/*.cpp"
    "${QJSX_ROOT}/common/runtime/modules/*.cpp"
    "${QJSX_ROOT}/common/agent/*.cpp")

set(QJSX_FREERTOS_SOURCES "${QJSX_ROOT}/ports/freertos/platform_freertos.cpp")

# the POSIX functions the newlib of the Arm toolchain lacks (RP2350, i.MX
# RT1062): its folder goes before the system headers, its source in the
# firmware
set(QJSX_NEWLIB_COMPAT_DIR "${QJSX_ROOT}/ports/freertos/compat")
set(QJSX_NEWLIB_COMPAT_SOURCES "${QJSX_NEWLIB_COMPAT_DIR}/posix_compat.cpp")

# the watch of changing pins of a FreeRTOS port that implements hal_gpio.h
set(QJSX_FREERTOS_GPIO_SOURCES "${QJSX_ROOT}/ports/freertos/gpio_watch.cpp")

# the hardware modules (common/device/), one list per hal interface
set(QJSX_DEVICE_BOARD_SOURCES "${QJSX_ROOT}/common/device/board_module.cpp")
set(QJSX_DEVICE_GPIO_SOURCES "${QJSX_ROOT}/common/device/gpio_module.cpp")
set(QJSX_DEVICE_RMT_SOURCES "${QJSX_ROOT}/common/device/rmt_module.cpp")
set(QJSX_DEVICE_USB_SOURCES "${QJSX_ROOT}/common/device/usb_module.cpp")
set(QJSX_DEVICE_I2C_SOURCES "${QJSX_ROOT}/common/device/i2c_module.cpp")
set(QJSX_DEVICE_SPI_SOURCES "${QJSX_ROOT}/common/device/spi_module.cpp")
set(QJSX_DEVICE_ADC_SOURCES "${QJSX_ROOT}/common/device/adc_module.cpp")
set(QJSX_DEVICE_PWM_SOURCES "${QJSX_ROOT}/common/device/pwm_module.cpp")
set(QJSX_DEVICE_DAC_SOURCES "${QJSX_ROOT}/common/device/dac_module.cpp")
set(QJSX_DEVICE_SERIAL_SOURCES "${QJSX_ROOT}/common/device/serial_module.cpp")

# the module sys/draw (common/draw: drawing in memory for the displays;
# EVALUATION, 2026-11-17): only the ports built with -DQJSX_DRAW=ON add it
set(QJSX_DRAW_SOURCES
    "${QJSX_ROOT}/common/draw/draw.cpp"
    "${QJSX_ROOT}/common/draw/font.cpp"
    "${QJSX_ROOT}/common/draw/image.cpp"
    "${QJSX_ROOT}/common/draw/draw_module.cpp")

set(QJSX_INCLUDE_DIRS
    "${QJSX_ROOT}/engine/qjsx"
    "${QJSX_ROOT}/common/jsbind"
    "${QJSX_ROOT}/common/runtime"
    "${QJSX_ROOT}/common/runtime/modules"
    "${QJSX_ROOT}/common/agent"
    "${QJSX_ROOT}/common/board"
    "${QJSX_ROOT}/common/hal"
    "${QJSX_ROOT}/common/device"
    "${QJSX_ROOT}/common/draw"
    "${QJSX_ROOT}/common/drivers"
    "${QJSX_ROOT}/ports/freertos")

set(QJSX_DEFINES
    "CONFIG_VERSION=\"${QJSX_QUICKJS_VERSION}\""
    "QJSX_NO_COMPILER")

# for a board whose JS heap is small (no PSRAM): QuickJS's arenas of small
# blocks are 1 KB instead of 4 KB and hold the blocks up to 128 bytes instead
# of 512 (an arena per block size in use: 4 KB ones left half of the heap
# empty); 4 empty arenas are kept for the next request (engine-changes.md Q);
# the states of async functions (above 128 bytes: the heap of the board, not
# the arenas) are kept for the next call, 8 of them, 2 KB in all (X)
set(QJSX_SMALL_HEAP_DEFINES
    "JS_MALLOC_ARENA_SIZE=1024"
    "JS_MALLOC_MAX_SMALL_SIZE=128"
    "JS_MALLOC_ARENA_CACHE=4"
    "JS_ASYNC_STATE_CACHE=8"
    "JS_ASYNC_STATE_CACHE_BYTES=2048")

# measure (temporary, 2026-11-13): sizes of the blocks of the JS heap, global
# __allocHistogram(); idf.py -DQJSX_ALLOC_HISTOGRAM=ON (stays in the CMake cache)
if(QJSX_ALLOC_HISTOGRAM)
    list(APPEND QJSX_DEFINES "QJSX_ALLOC_HISTOGRAM")
endif()

# the sampling profiler of the agent ("qjsx profile", common/agent/profiler.*):
# off by default on a board; idf.py -DQJSX_PROFILER=ON (stays in the CMake cache)
if(QJSX_PROFILER)
    list(APPEND QJSX_DEFINES "QJSX_PROFILER")
endif()

# measure (temporary, 2026-11-17): samples of the instruction address of the
# JS thread, globals __nativeProfileStart(intervalUs, capacity) and
# __nativeProfileStop(); only the i.MX RT1062 port implements it among the
# boards: tools/teensy.ps1 configure -DQJSX_NATIVE_PROFILER=ON (stays in the
# CMake cache). The desktop has it on Windows (2026-12-10): premake5 ...
# --native-profiler, samples named by tools/profile/native-profile.sh
if(QJSX_NATIVE_PROFILER)
    list(APPEND QJSX_DEFINES "QJSX_NATIVE_PROFILER")
endif()

# measure (temporary, 2026-11-16): the memory map of the board, global
# __memoryMap(title), one pass of the GC, global __gc(), and (2026-12-10) the
# JS functions called or not since they were read, global __calledFunctions();
# idf.py -DQJSX_MEMORY_MAP=ON (stays in the CMake cache)
if(QJSX_MEMORY_MAP)
    list(APPEND QJSX_DEFINES "QJSX_MEMORY_MAP")
endif()


# as in premake5.lua (qjsx-engine-target); the engine is upstream code: its warnings
# are not ours to fix. On Xtensa and ARM int32_t is a long (32 bits, like
# int): QuickJS mixes int * and int32_t *, and %x with uint32_t, harmlessly,
# but GCC 14+ makes the first an error.
set(QJSX_ENGINE_OPTIONS
    "-std=gnu11"
    "-Wno-incompatible-pointer-types"
    "-Wno-format"
    "-D_GNU_SOURCE"
    "-fwrapv"
    "-Wno-array-bounds"
    "-Wno-format-truncation"
    "-Wno-infinite-recursion"
    "-Wno-error")
