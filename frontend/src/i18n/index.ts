// i18next set-up. Every visible string lives in a catalogue (spec §13); English ships first and
// Ukrainian can be added as another JSON file without touching components.
import i18n from "i18next";
import { initReactI18next } from "react-i18next";

import en from "./en.json";

export const defaultNS = "translation";
export const resources = { en: { translation: en } } as const;

void i18n.use(initReactI18next).init({
  resources,
  lng: "en",
  fallbackLng: "en",
  // React already escapes output.
  interpolation: { escapeValue: false },
});

export default i18n;
