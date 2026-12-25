// Autolinking settings (Expo's autolinking reads this file).
//
// With SKIP_SKIA_ANDROID=1, Android builds leave out @shopify/react-native-skia. eas.json sets it
// for development builds only. Every EAS build with Skia's native part has been killed while
// Skia's C++ compiled (2026-12-24), and the native handwriting test doesn't need it. A build
// without Skia draws handwritten pages as pictures instead (see src/components/notes/skia-ink.ts).
module.exports = {
  dependencies:
    process.env.SKIP_SKIA_ANDROID === '1'
      ? { '@shopify/react-native-skia': { platforms: { android: null } } }
      : {},
};
