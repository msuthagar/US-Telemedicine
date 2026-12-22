import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiFetch, clearSession, getStoredUser, getToken, setSession } from '../lib/api';

const AuthContext = createContext(null);

const FALLBACK_STATES = [
  { code: 'AL', name: 'Alabama' }, { code: 'AK', name: 'Alaska' }, { code: 'AZ', name: 'Arizona' },
  { code: 'AR', name: 'Arkansas' }, { code: 'CA', name: 'California' }, { code: 'CO', name: 'Colorado' },
  { code: 'CT', name: 'Connecticut' }, { code: 'DE', name: 'Delaware' }, { code: 'DC', name: 'District of Columbia' },
  { code: 'FL', name: 'Florida' }, { code: 'GA', name: 'Georgia' }, { code: 'HI', name: 'Hawaii' },
  { code: 'ID', name: 'Idaho' }, { code: 'IL', name: 'Illinois' }, { code: 'IN', name: 'Indiana' },
  { code: 'IA', name: 'Iowa' }, { code: 'KS', name: 'Kansas' }, { code: 'KY', name: 'Kentucky' },
  { code: 'LA', name: 'Louisiana' }, { code: 'ME', name: 'Maine' }, { code: 'MD', name: 'Maryland' },
  { code: 'MA', name: 'Massachusetts' }, { code: 'MI', name: 'Michigan' }, { code: 'MN', name: 'Minnesota' },
  { code: 'MS', name: 'Mississippi' }, { code: 'MO', name: 'Missouri' }, { code: 'MT', name: 'Montana' },
  { code: 'NE', name: 'Nebraska' }, { code: 'NV', name: 'Nevada' }, { code: 'NH', name: 'New Hampshire' },
  { code: 'NJ', name: 'New Jersey' }, { code: 'NM', name: 'New Mexico' }, { code: 'NY', name: 'New York' },
  { code: 'NC', name: 'North Carolina' }, { code: 'ND', name: 'North Dakota' }, { code: 'OH', name: 'Ohio' },
  { code: 'OK', name: 'Oklahoma' }, { code: 'OR', name: 'Oregon' }, { code: 'PA', name: 'Pennsylvania' },
  { code: 'RI', name: 'Rhode Island' }, { code: 'SC', name: 'South Carolina' }, { code: 'SD', name: 'South Dakota' },
  { code: 'TN', name: 'Tennessee' }, { code: 'TX', name: 'Texas' }, { code: 'UT', name: 'Utah' },
  { code: 'VT', name: 'Vermont' }, { code: 'VA', name: 'Virginia' }, { code: 'WA', name: 'Washington' },
  { code: 'WV', name: 'West Virginia' }, { code: 'WI', name: 'Wisconsin' }, { code: 'WY', name: 'Wyoming' },
];

export function AuthProvider({ children }) {
  const [user, setUser] = useState(() => getStoredUser());
  const [loading, setLoading] = useState(true);
  const [redFlagAlert, setRedFlagAlert] = useState(null);
  const [meta, setMeta] = useState({
    us_states: FALLBACK_STATES,
    us_timezones: [
      'America/New_York',
      'America/Chicago',
      'America/Denver',
      'America/Los_Angeles',
      'America/Anchorage',
      'Pacific/Honolulu',
    ],
    allowed_conditions: [
      'Cold & Flu',
      'Skin Rashes & Dermatology',
      'Allergies & Sinus',
      'Urinary Tract Infection (UTI)',
      'Routine Non-Controlled Refill',
      'Mild Digestive & GI Care',
      'Pink Eye & Minor Ear Care',
    ],
    supported_languages: ['English'],
    default_live_video_fee_usd: 69,
    default_async_express_fee_usd: 29,
    hipaa_idle_timeout_minutes: 15,
    hipaa_warning_minute: 13,
    noshow_grace_minutes: 15,
  });

  useEffect(() => {
    apiFetch('/meta/constants')
      .then((d) => {
        if (d?.us_states) setMeta(d);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const tok = getToken();
    if (!tok) {
      setLoading(false);
      return;
    }
    apiFetch('/auth/me')
      .then((d) => {
        if (d?.user) {
          setUser(d.user);
          setSession(tok, d.user);
        }
      })
      .catch(() => {
        clearSession();
        setUser(null);
      })
      .finally(() => setLoading(false));
  }, []);

  const completeLogin = useCallback((token, userObj) => {
    setSession(token, userObj);
    setUser(userObj);
  }, []);

  const logout = useCallback(async (reason = 'user_logout') => {
    try {
      if (getToken()) {
        await apiFetch('/auth/logout', {
          method: 'POST',
          body: JSON.stringify({ reason }),
        });
      }
    } catch {
      // Clear local session regardless
    } finally {
      clearSession();
      setUser(null);
    }
  }, []);

  const portalPathForRole = useCallback((role) => {
    if (role === 'doctor') return '/doctor';
    if (role === 'admin') return '/internal-admin';
    return '/patient';
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        meta,
        redFlagAlert,
        setRedFlagAlert,
        completeLogin,
        logout,
        portalPathForRole,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);