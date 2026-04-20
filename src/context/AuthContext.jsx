import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { api } from '../api';
import i18n from '../i18n';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const token = localStorage.getItem('tc_token');
    if (token) {
      api.me()
        .then((u) => {
          setUser(u);
          if (u.preferred_language) {
            i18n.changeLanguage(u.preferred_language);
            localStorage.setItem('tc_lang', u.preferred_language);
          }
        })
        .catch(() => localStorage.removeItem('tc_token'))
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

  return (
    <AuthContext.Provider value={{ user, loading, login, logout, updateLanguage }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
