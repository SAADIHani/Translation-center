import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { api } from '../api';
import i18n from '../i18n';

const AuthContext = createContext(null);

function applyTheme(theme) {
  const nextTheme = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', nextTheme);
  try { localStorage.setItem('tc_theme', nextTheme); } catch {}
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    try {
      applyTheme(localStorage.getItem('tc_theme') || 'light');
    } catch {
      applyTheme('light');
    }
    const token = localStorage.getItem('tc_token');
    if (token) {
      api.me()
        .then((u) => {
          setUser(u);
          if (u.preferred_language) {
            i18n.changeLanguage(u.preferred_language);
            localStorage.setItem('tc_lang', u.preferred_language);
          }
          applyTheme(u.theme_preference || 'light');
        })
        .catch((err) => {
          if (err?.status === 401 || err?.status === 403) {
            localStorage.removeItem('tc_token');
          }
        })
        .finally(() => setLoading(false));
    } else {
      setLoading(false);
    }
  }, []);

  const login = useCallback(async (email, password) => {
    const { token, user: u } = await api.login(email, password);
    localStorage.setItem('tc_token', token);
    setUser(u);
    if (u.preferred_language) {
      i18n.changeLanguage(u.preferred_language);
      localStorage.setItem('tc_lang', u.preferred_language);
    }
    applyTheme(u.theme_preference || 'light');
    return u;
  }, []);

  const logout = useCallback(async () => {
    await api.logout().catch(() => {});
    localStorage.removeItem('tc_token');
    setUser(null);
  }, []);

  const updateLanguage = useCallback(async (lang) => {
    if (!user) return;
    await api.setLanguage(user.id, lang);
    i18n.changeLanguage(lang);
    localStorage.setItem('tc_lang', lang);
    setUser((u) => ({ ...u, preferred_language: lang }));
  }, [user]);

  const updateTheme = useCallback(async (theme) => {
    if (!user) return;
    await api.setTheme(user.id, theme);
    applyTheme(theme);
    setUser((currentUser) => ({ ...currentUser, theme_preference: theme }));
  }, [user]);

  return (
    <AuthContext.Provider value={{ user, loading, login, logout, updateLanguage, updateTheme }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
