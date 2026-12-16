import { useCallback, useEffect, useState } from 'react';
import { getLocale, onLocaleChange, setLocale as setI18nLocale, t } from '../../i18n/index.js';

/**
 * Subscribe to locale changes and keep document language & meta description synced.
 */
export function useLocale() {
  const [locale, setLocaleState] = useState(() => getLocale());

  useEffect(() => {
    const syncMeta = (loc) => {
      document.documentElement.lang = loc;
      const metaDesc = document.querySelector('meta[name="description"]');
      if (metaDesc) {
        metaDesc.setAttribute('content', t('player.metaDescription', {}, loc));
      }
    };

    syncMeta(getLocale());
    return onLocaleChange((next) => {
      setLocaleState(next);
      syncMeta(next);
    });
  }, []);

  const setLocale = useCallback((nextLocale) => {
    setI18nLocale(nextLocale);
  }, []);

  return { locale, setLocale, t };
}
