// Expo's DOM runtime as the entry Expo generates for a DOM component's page gets it (metro.config.js
// sends that entry's import of 'expo/dom/internal' here): the same, after the page's start.
// Imports run in order, so dom-start runs before Expo's runtime loads (see there for why).
import '@/lib/dom-start';

export * from 'expo/dom/internal';
