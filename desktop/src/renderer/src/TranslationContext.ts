import { createContext, useContext } from "react";
import { getT } from "./i18n";

export const TranslationContext = createContext(getT("zh-CN", "zh-CN"));
export const useTranslation = () => useContext(TranslationContext);
