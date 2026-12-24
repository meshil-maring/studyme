const { getDefaultConfig } = require('expo/metro-config');
const { withUniwindConfig } = require('uniwind/metro');

/** @type {import('expo/metro-config').MetroConfig} */
const config = getDefaultConfig(__dirname);

// expo-sqlite on web: load the .wasm file and enable SharedArrayBuffer (the same headers as
// public/_headers; require-corp because Safari doesn't support credentialless).
config.resolver.assetExts.push('wasm');
config.server.enhanceMiddleware = (middleware) => {
  return (req, res, next) => {
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    // Python for the code sandbox, which runs in an opaque origin: as public/_headers does.
    if (req.url && req.url.startsWith('/pyodide/')) {
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      res.setHeader('Access-Control-Allow-Origin', '*');
    }
    middleware(req, res, next);
  };
};

// Uniwind (Tailwind for React Native) must be the outermost wrapper.
const uniwindConfig = withUniwindConfig(config, {
  cssEntryFile: './src/global.css',
  dtsFile: './src/uniwind-types.d.ts',
});

// Settings → App font: the app's own files (src/) get react-native through
// src/lib/react-native-app-font.tsx, whose Text and TextInput use the chosen font. The files in
// that file's own folder, src/lib/, and libraries get react-native as usual (through Uniwind,
// which the call below goes on to).
//
// The rule goes by folder, not by file, because Metro remembers one answer for each folder and
// module name (resolveDependency in metro/src/node-haste/DependencyGraph.js) and forgets them all
// when any file changes. When only the font file itself was excepted, the first file of src/lib/
// to be looked up decided for the whole folder. If it wasn't the font file, the font file got
// itself as react-native, Platform was undefined and every screen failed ("Cannot read property
// 'select' of undefined", 2026-12-25). None of the other files in src/lib/ draws text, so they
// lose nothing. A component that draws text belongs in src/components/.
const path = require('path');
const sameCase = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
const srcDir = sameCase(path.resolve(__dirname, 'src') + path.sep);
const appFontModule = path.resolve(__dirname, 'src/lib/react-native-app-font.tsx');
const appFontDir = sameCase(path.dirname(appFontModule));
// The textbook reader (an Expo DOM component) on Android: the entry Expo generates for a DOM
// component's page gets Expo's DOM runtime through src/lib/dom-runtime.ts, which first makes sure
// the page can start even when react-native-webview's start script comes late (src/lib/dom-start.ts).
const domComponentEntry = /[\\/]expo[\\/]dom[\\/]entry\.js$/;
const domRuntimeModule = path.resolve(__dirname, 'src/lib/dom-runtime.ts');
const uniwindResolve = uniwindConfig.resolver.resolveRequest;
uniwindConfig.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === 'expo/dom/internal' && domComponentEntry.test(context.originModulePath)) {
    return { type: 'sourceFile', filePath: domRuntimeModule };
  }
  if (moduleName === 'react-native') {
    const origin = sameCase(context.originModulePath);
    if (origin.startsWith(srcDir) && path.dirname(origin) !== appFontDir) {
      return { type: 'sourceFile', filePath: appFontModule };
    }
  }
  return uniwindResolve(context, moduleName, platform);
};

module.exports = uniwindConfig;
