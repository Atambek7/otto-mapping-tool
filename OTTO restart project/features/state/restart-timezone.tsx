"use client";

import { createContext, useContext, useEffect, useState, useMemo, useCallback } from "react";
import type { ReactNode } from "react";
import { useLocaleText } from "@/features/i18n";

export interface TimezoneOption {
  id: string;
  name: string;
  offsetName: string;
  subtext: string;
  badge: string;
}

export function getTimezoneOptions(isEn: boolean): TimezoneOption[] {
  return [
    {
      id: "auto",
      name: isEn ? "Auto (Browser)" : "Авто (Браузер)",
      offsetName: isEn ? "Local time" : "Местное время",
      subtext: isEn ? "Detected automatically from browser settings" : "Определяется автоматически по настройкам браузера",
      badge: "AUTO",
    },
    {
      id: "Europe/Berlin",
      name: isEn ? "Berlin (OTTO Market)" : "Берлин (OTTO Market)",
      offsetName: "CET · UTC+1",
      subtext: isEn ? "Germany · Official OTTO Marketplace timezone" : "Германия · Официальное время маркетплейса OTTO",
      badge: "CET",
    },
    {
      id: "Europe/Moscow",
      name: isEn ? "Moscow" : "Москва",
      offsetName: "MSK · UTC+3",
      subtext: isEn ? "Moscow Standard Time" : "Московское стандартное время",
      badge: "MSK",
    },
    {
      id: "Asia/Tashkent",
      name: isEn ? "Tashkent / Samarkand" : "Ташкент / Самарканд",
      offsetName: "UZT · UTC+5",
      subtext: isEn ? "Uzbekistan Standard Time" : "Стандартное время Узбекистана",
      badge: "UZT",
    },
    {
      id: "Asia/Almaty",
      name: isEn ? "Almaty / Astana" : "Алматы / Астана",
      offsetName: "ALMT · UTC+5",
      subtext: isEn ? "Kazakhstan Standard Time" : "Стандартное время Казахстана",
      badge: "ALMT",
    },
    {
      id: "Asia/Dubai",
      name: isEn ? "Dubai" : "Дубай",
      offsetName: "GST · UTC+4",
      subtext: isEn ? "UAE Standard Time (Gulf)" : "Стандартное время ОАЭ (Персидский залив)",
      badge: "GST",
    },
    {
      id: "UTC",
      name: isEn ? "UTC (Server time)" : "UTC (Серверное время)",
      offsetName: "UTC+0",
      subtext: isEn ? "Coordinated Universal Time" : "Универсальное координированное время",
      badge: "UTC",
    },
  ];
}

export const TIMEZONE_OPTIONS: TimezoneOption[] = getTimezoneOptions(false);

export interface FormattedEventTime {
  date: string;
  time: string;
  full: string;
  tzBadge: string;
}

interface TimezoneContextType {
  timezone: string;
  resolvedTimezone: string;
  detectedBrowserTz: string;
  setTimezone: (tz: string) => void;
  formatDate: (value: string | null | undefined) => string;
  formatEventTime: (value: string | null | undefined) => FormattedEventTime;
}

const TimezoneContext = createContext<TimezoneContextType | null>(null);

const STORAGE_KEY = "otto_restart_timezone";

export function RestartTimezoneProvider({ children }: { children: ReactNode }) {
  const { locale } = useLocaleText();
  const [timezone, setTimezoneState] = useState<string>("auto");
  const [detectedBrowserTz, setDetectedBrowserTz] = useState<string>("UTC");

  useEffect(() => {
    try {
      const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      setDetectedBrowserTz(browserTz);

      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        setTimezoneState(saved);
      }
    } catch {
      // In-memory selection fallback
    }
  }, []);

  const resolvedTimezone = useMemo(() => {
    if (timezone === "auto") {
      return detectedBrowserTz;
    }
    return timezone;
  }, [timezone, detectedBrowserTz]);

  const tzBadge = useMemo(() => {
    const match = TIMEZONE_OPTIONS.find((opt) => opt.id === timezone);
    if (match && match.id !== "auto") return match.badge;
    if (timezone === "auto") {
      if (detectedBrowserTz === "Asia/Tashkent" || detectedBrowserTz === "Asia/Samarkand") return "UZT";
      if (detectedBrowserTz === "Europe/Moscow") return "MSK";
      if (detectedBrowserTz === "Europe/Berlin") return "CET";
      if (detectedBrowserTz === "UTC") return "UTC";
      return "LOCAL";
    }
    return timezone;
  }, [timezone, detectedBrowserTz]);

  function setTimezone(tz: string) {
    setTimezoneState(tz);
    try {
      localStorage.setItem(STORAGE_KEY, tz);
    } catch {
      // Ignore localStorage errors
    }
  }

  const formatDate = useCallback(
    (value: string | null | undefined): string => {
      if (!value) return "—";
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return "—";
      try {
        return new Intl.DateTimeFormat(locale, {
          dateStyle: "short",
          timeStyle: "short",
          timeZone: resolvedTimezone,
        }).format(date);
      } catch {
        return date.toISOString().slice(0, 16).replace("T", " ");
      }
    },
    [locale, resolvedTimezone],
  );

  const formatEventTime = useCallback(
    (value: string | null | undefined): FormattedEventTime => {
      if (!value) return { date: "—", time: "—", full: "—", tzBadge: "—" };
      const d = new Date(value);
      if (Number.isNaN(d.getTime())) return { date: "—", time: "—", full: "—", tzBadge: "—" };

      try {
        const date = new Intl.DateTimeFormat(locale, {
          day: "2-digit",
          month: "2-digit",
          year: "numeric",
          timeZone: resolvedTimezone,
        }).format(d);

        const time = new Intl.DateTimeFormat(locale, {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          timeZone: resolvedTimezone,
        }).format(d);

        return {
          date,
          time,
          full: `${date}, ${time} (${tzBadge})`,
          tzBadge,
        };
      } catch {
        return {
          date: d.toISOString().slice(0, 10),
          time: d.toISOString().slice(11, 19),
          full: `${d.toISOString()} (UTC)`,
          tzBadge: "UTC",
        };
      }
    },
    [locale, resolvedTimezone, tzBadge],
  );

  return (
    <TimezoneContext.Provider
      value={{
        timezone,
        resolvedTimezone,
        detectedBrowserTz,
        setTimezone,
        formatDate,
        formatEventTime,
      }}
    >
      {children}
    </TimezoneContext.Provider>
  );
}

export function useRestartTimezone() {
  const context = useContext(TimezoneContext);
  if (!context) {
    return {
      timezone: "auto",
      resolvedTimezone: "UTC",
      detectedBrowserTz: "UTC",
      setTimezone: () => { },
      formatDate: (val: string | null | undefined) => (val ? new Date(val).toLocaleString("ru-RU") : "—"),
      formatEventTime: (val: string | null | undefined) => ({
        date: val ? new Date(val).toLocaleDateString("ru-RU") : "—",
        time: val ? new Date(val).toLocaleTimeString("ru-RU") : "—",
        full: val ? new Date(val).toLocaleString("ru-RU") : "—",
        tzBadge: "UTC",
      }),
    };
  }
  return context;
}

