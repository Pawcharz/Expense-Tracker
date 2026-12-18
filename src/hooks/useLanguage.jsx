import { createContext, useContext, useState, useEffect } from 'react';
import { supabase } from '../lib/supabase';
import { cachedSettings, fetchUserSettings, rememberSettings } from '../lib/userSettings';
import { useAuth } from './useAuth';
import en from '../locales/en';
import pl from '../locales/pl';

const translations = { en, pl };
const LanguageContext = createContext(null);

export function LanguageProvider({ children }) {
  const { user } = useAuth();
  const [language, setLanguage] = useState(() => cachedSettings(user?.id)?.language || 'en');

  useEffect(() => {
    if (!user) { setLanguage('en'); return; }
    const cached = cachedSettings(user.id);
    if (cached?.language) setLanguage(cached.language);
    fetchUserSettings(user.id).then((data) => {
      if (data) {
        if (data.language) setLanguage(data.language);
      } else {
        // supabase-js only sends a query once it is awaited or then-ed.
        supabase.from('user_settings').upsert({ user_id: user.id, language: 'en' }).then(() => {});
      }
    });
  }, [user?.id]);

  async function changeLanguage(lang) {
    setLanguage(lang);
    if (user) {
      rememberSettings(user.id, { language: lang });
      await supabase.from('user_settings').upsert({ user_id: user.id, language: lang });
    }
  }

  function t(key) {
    return translations[language]?.[key] ?? translations['en']?.[key] ?? key;
  }

  return (
    <LanguageContext.Provider value={{ language, changeLanguage, t }}>
      {children}
    </LanguageContext.Provider>
  );
}

export function useLanguage() {
  return useContext(LanguageContext);
}
