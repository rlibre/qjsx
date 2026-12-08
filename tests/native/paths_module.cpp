/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Native module "paths_test": the functions of common/runtime/paths.h called
// from JS (tests/paths.test.js). Only built into qjsx-tests.
#include "jsbind.h"
#include "memory.h"
#include "modules.h"
#include "paths.h"

namespace {

/**
 * A JS string of 'text' (copied).
 */
js::Value stringValue(const char *text) {
    JSContext *ctx = js::context();
    return js::Value(ctx, JS_NewString(ctx, text));
}

/**
 * A JS string of 'text', then 'text' freed (memory::).
 */
js::Value ownedStringValue(char *text) {
    js::Value result = stringValue(text);
    memory::release(text);
    return result;
}

/**
 * JS: join(folder, name) -> paths::join.
 */
js::Value join(js::Str folder, js::Str name) {
    return ownedStringValue(paths::join(folder.data(), name.data()));
}

/**
 * JS: baseName(path) -> paths::baseName.
 */
js::Value baseName(js::Str path) {
    return stringValue(paths::baseName(path.data()));
}

/**
 * JS: extension(path) -> paths::extension.
 */
js::Value extension(js::Str path) {
    return stringValue(paths::extension(path.data()));
}

/**
 * JS: hasExtension(path, extension) -> paths::hasExtension.
 */
bool hasExtension(js::Str path, js::Str wanted) {
    return paths::hasExtension(path.data(), wanted.data());
}

/**
 * JS: folder(path) -> paths::folder.
 */
js::Value folder(js::Str path) {
    return ownedStringValue(paths::folder(path.data()));
}

} // namespace

/**
 * Module "paths_test".
 */
JS_MODULE(paths_test, module) {
    JS_FUNCTION(module, join);
    JS_FUNCTION(module, baseName);
    JS_FUNCTION(module, extension);
    JS_FUNCTION(module, hasExtension);
    JS_FUNCTION(module, folder);
}

/**
 * Registers the module "paths_test"; called by registerTestModules().
 */
void registerPathsTestModule() {
    rt::registerNativeModule("paths_test", &jsNewModule_paths_test);
}
