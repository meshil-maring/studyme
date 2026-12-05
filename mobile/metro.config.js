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
// src/lib/react-native-app-font.tsx, whose Text and TextInput use the chosen font. That file and
// libraries get react-native as usual (through Uniwind, which the call below goes on to).
const path = require('path');
const sameCase = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
const srcDir = sameCase(path.resolve(__dirname, 'src') + path.sep);
const appFontModule = path.resolve(__dirname, 'src/lib/react-native-app-font.tsx');
const uniwindResolve = uniwindConfig.resolver.resolveRequest;
uniwindConfig.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === 'react-native') {
    const origin = sameCase(context.originModulePath);
    if (origin.startsWith(srcDir) && origin !== sameCase(appFontModule)) {
      return { type: 'sourceFile', filePath: appFontModule };
    }
  }
  return uniwindResolve(context, moduleName, platform);
};

module.exports = uniwindConfig;
