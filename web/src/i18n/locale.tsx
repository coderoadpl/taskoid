import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { z } from 'zod';

import { readBrowserPreference, writeBrowserPreference } from '../lib/browser-storage.js';
import { translator, type Locale, type Translate } from '../lib/copy.js';
import { phrasesFor } from '../lib/phrases.js';

interface I18nValue {
  locale: Locale;
  t: Translate;
  f: ReturnType<typeof phrasesFor>;
  setLocale: (locale: Locale) => void;
}

const I18n = createContext<I18nValue>({ locale: 'en', t: translator('en'), f: phrasesFor('en'), setLocale: () => undefined });
const localeSchema = z.enum(['en', 'pl']);

export const useI18n = () => useContext(I18n);

const browserLocale = (): Locale => {
  for (const language of (navigator.languages ?? [navigator.language])) {
    const locale = localeSchema.safeParse(language.toLowerCase().split('-')[0]);
    if (locale.success) return locale.data;
  }
  return 'en';
};

export const initializeDocumentLocale = () => {
  document.documentElement.lang = browserLocale();
};

export const LocaleProvider = ({
  userId,
  workspaceLocale,
  children,
}: {
  userId?: string;
  workspaceLocale?: Locale | undefined;
  children: ReactNode;
}) => {
  const storageKey = userId === undefined ? undefined : `taskoid-locale:${userId}`;
  const [override, setOverride] = useState(() =>
    storageKey === undefined ? undefined : localeSchema.safeParse(readBrowserPreference(storageKey)).data,
  );
  const locale = override ?? workspaceLocale ?? browserLocale();

  useEffect(() => {
    if (userId === undefined) return;
    const previous = document.documentElement.lang;
    document.documentElement.lang = locale;
    return () => { document.documentElement.lang = previous; };
  }, [locale, userId]);

  const setLocale = (next: Locale) => {
    if (storageKey !== undefined) writeBrowserPreference(storageKey, next);
    setOverride(next);
  };

  return <I18n value={{ locale, t: translator(locale), f: phrasesFor(locale), setLocale }}>{children}</I18n>;
};
