'use client';

import { useEffect } from 'react';
import { useFinZenStore } from '@/store/finzen-store';

/** Mantiene el idioma del documento alineado con la preferencia activa. */
export function DocumentLocale() {
  const locale = useFinZenStore((state) => state.locale);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  return null;
}
