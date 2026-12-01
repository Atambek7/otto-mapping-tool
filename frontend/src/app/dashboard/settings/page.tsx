"use client";

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { setAppLanguage } from "@/lib/i18n";
import { fetchWithAuth } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Settings,
  Save,
  Bot,
  Eye,
  EyeOff,
  User,
  ShieldCheck,
  KeyRound,
  Trash2,
  Info,
  CheckCircle2,
  AlertCircle,
  Sparkles,
  Lock,
  Check,
  Globe,
  RefreshCw,
  ExternalLink,
} from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogClose,
} from "@/components/ui/dialog";

interface AIModelOption {
  id: string;
  label: string;
  model: string;
  reasoning_effort: string | null;
  description: string;
}

interface UserSettings {
  username: string;
  has_openai_key: boolean;
  openai_api_key_masked: string | null;
  ai_model_preset?: string;
  available_ai_models?: AIModelOption[];
}

interface CheckKeyResult {
  status: "active" | "exhausted" | "missing" | "error";
  code?: string;
  message?: string;
  email?: string | null;
  organization?: string | null;
  has_spend_limit?: boolean;
}

export default function SettingsPage() {
  const { t, i18n } = useTranslation();
  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savingModel, setSavingModel] = useState(false);
  const [checkingKey, setCheckingKey] = useState(false);
  const [keyStatusResult, setKeyStatusResult] = useState<CheckKeyResult | null>(null);
  const [showApiKey, setShowApiKey] = useState(false);
  const [inputValue, setInputValue] = useState("");
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [currentLang, setCurrentLang] = useState<"ru" | "en">("ru");

  useEffect(() => {
    loadSettings();
    const active = (i18n.language === "en" ? "en" : "ru") as "ru" | "en";
    setCurrentLang(active);
  }, [i18n.language]);

  const handleLanguageChange = (lang: "ru" | "en") => {
    setCurrentLang(lang);
    setAppLanguage(lang);
  };

  const loadSettings = async () => {
    try {
      const res = await fetchWithAuth("/settings/me");
      if (res.ok) {
        const data = await res.json();
        setSettings(data);
        setInputValue("");
      }
    } catch (e) {
      console.error("Failed to load settings", e);
    } finally {
      setLoading(false);
    }
  };

  const handleCheckKey = async () => {
    setCheckingKey(true);
    setKeyStatusResult(null);
    try {
      const payload = inputValue.trim() ? { openai_api_key: inputValue.trim() } : {};
      const res = await fetchWithAuth("/settings/check-key", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error("Check failed");
      const data: CheckKeyResult = await res.json();
      setKeyStatusResult(data);
      if (data.status === "active") {
        toast.success(data.message || t("settings.key_status_active"));
      } else if (data.status === "exhausted") {
        toast.error(t("settings.key_status_exhausted"));
      } else {
        toast.error(data.message || "Ошибка проверки ключа");
      }
    } catch (e) {
      console.error("Check error", e);
      toast.error("Не удалось проверить статус ключа OpenAI");
    } finally {
      setCheckingKey(false);
    }
  };

  const handleSave = async () => {
    if (!inputValue.trim()) {
      toast.info(t("settings.enter_key_to_save"));
      return;
    }
    setSaving(true);
    try {
      const res = await fetchWithAuth(`/settings/me`, {
        method: "POST",
        body: JSON.stringify({
          openai_api_key: inputValue.trim(),
        }),
      });
      if (!res.ok) throw new Error("Save failed");
      const updated = await res.json();
      setSettings(updated);
      setInputValue("");
      toast.success(t("settings.saved_toast"));
    } catch (e) {
      console.error("Save error", e);
      toast.error(t("settings.save_error_toast"));
    } finally {
      setSaving(false);
    }
  };

  const handleModelChange = async (presetId: string) => {
    if (savingModel || settings?.ai_model_preset === presetId) return;
    setSavingModel(true);
    try {
      const res = await fetchWithAuth(`/settings/me`, {
        method: "POST",
        body: JSON.stringify({ ai_model_preset: presetId }),
      });
      if (!res.ok) throw new Error("Save model failed");
      const updated = await res.json();
      setSettings(updated);
      const label = updated.available_ai_models?.find((m: AIModelOption) => m.id === presetId)?.label || presetId;
      toast.success(`Модель ИИ изменена на ${label}`);
    } catch (e) {
      console.error("Save model error", e);
      toast.error("Не удалось сохранить модель ИИ");
    } finally {
      setSavingModel(false);
    }
  };

  const handleDeleteKey = async () => {
    setSaving(true);
    try {
      const res = await fetchWithAuth(`/settings/me`, {
        method: "POST",
        body: JSON.stringify({ openai_api_key: "" }),
      });
      if (!res.ok) throw new Error("Delete failed");
      const updated = await res.json();
      setSettings(updated);
      setInputValue("");
      setDeleteDialogOpen(false);
      toast.success(t("settings.key_deleted_toast"));
    } catch (e) {
      console.error("Delete error", e);
      toast.error(t("settings.save_error_toast"));
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="space-y-2">
          <div className="h-8 w-48 bg-slate-200 dark:bg-slate-800 rounded animate-pulse" />
          <div className="h-4 w-80 bg-slate-100 dark:bg-slate-800/60 rounded animate-pulse" />
        </div>
        <div className="h-44 bg-white dark:bg-[#0B0F19] rounded-xl border border-slate-200 dark:border-slate-800 animate-pulse" />
        <div className="h-44 bg-white dark:bg-[#0B0F19] rounded-xl border border-slate-200 dark:border-slate-800 animate-pulse" />
        <div className="h-72 bg-white dark:bg-[#0B0F19] rounded-xl border border-slate-200 dark:border-slate-800 animate-pulse" />
      </div>
    );
  }

  const usernameInitials = (settings?.username || "U")
    .substring(0, 2)
    .toUpperCase();

  return (
    <div className="max-w-3xl mx-auto space-y-8 pb-16">
      {/* Page Header */}
      <div>
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500 mb-1">
          <span>{t("settings.preferences_access")}</span>
        </div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
          {t("settings.title")}
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
          {t("settings.subtitle")}
        </p>
      </div>

      {/* Language Selector Card */}
      <div className="bg-white dark:bg-[#0B0F19] border border-slate-200 dark:border-slate-800 rounded-xl shadow-sm overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800/70 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-indigo-50 dark:bg-indigo-950/50 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
              <Globe className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                {t("settings.language_title")}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {t("settings.language_desc")}
              </p>
            </div>
          </div>
          <span className="text-xs font-medium px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 uppercase tracking-wide">
            {currentLang === "ru" ? "RU (Русский)" : "EN (English)"}
          </span>
        </div>

        <div className="p-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Russian Option */}
            <button
              type="button"
              onClick={() => handleLanguageChange("ru")}
              className={`text-left p-4 rounded-xl border transition-all cursor-pointer flex items-start justify-between ${
                currentLang === "ru"
                  ? "border-indigo-600 dark:border-indigo-500 bg-indigo-50/40 dark:bg-indigo-950/20 shadow-xs ring-2 ring-indigo-600/20 dark:ring-indigo-500/30"
                  : "border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 bg-white dark:bg-slate-900/40"
              }`}
            >
              <div className="flex items-center gap-3.5">
                <span className="text-2xl select-none" role="img" aria-label="Russian">
                  🇷🇺
                </span>
                <div>
                  <div className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                    {t("settings.lang_ru")}
                    <span className="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400">
                      RU
                    </span>
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {t("settings.lang_ru_sub")}
                  </div>
                </div>
              </div>
              <div
                className={`w-5 h-5 rounded-full flex items-center justify-center transition-colors shrink-0 mt-0.5 ${
                  currentLang === "ru"
                    ? "bg-indigo-600 text-white"
                    : "border border-slate-300 dark:border-slate-700"
                }`}
              >
                {currentLang === "ru" && <Check className="w-3 h-3 stroke-[3]" />}
              </div>
            </button>

            {/* English Option */}
            <button
              type="button"
              onClick={() => handleLanguageChange("en")}
              className={`text-left p-4 rounded-xl border transition-all cursor-pointer flex items-start justify-between ${
                currentLang === "en"
                  ? "border-indigo-600 dark:border-indigo-500 bg-indigo-50/40 dark:bg-indigo-950/20 shadow-xs ring-2 ring-indigo-600/20 dark:ring-indigo-500/30"
                  : "border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 bg-white dark:bg-slate-900/40"
              }`}
            >
              <div className="flex items-center gap-3.5">
                <span className="text-2xl select-none" role="img" aria-label="English">
                  🇬🇧
                </span>
                <div>
                  <div className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                    {t("settings.lang_en")}
                    <span className="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400">
                      EN
                    </span>
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {t("settings.lang_en_sub")}
                  </div>
                </div>
              </div>
              <div
                className={`w-5 h-5 rounded-full flex items-center justify-center transition-colors shrink-0 mt-0.5 ${
                  currentLang === "en"
                    ? "bg-indigo-600 text-white"
                    : "border border-slate-300 dark:border-slate-700"
                }`}
              >
                {currentLang === "en" && <Check className="w-3 h-3 stroke-[3]" />}
              </div>
            </button>
          </div>
        </div>
      </div>

      {/* Account Profile Card */}
      <div className="bg-white dark:bg-[#0B0F19] border border-slate-200 dark:border-slate-800 rounded-xl shadow-sm overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800/70 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-600 dark:text-slate-300">
              <User className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                {t("settings.account_title")}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {t("settings.account_desc")}
              </p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border border-emerald-200/60 dark:border-emerald-800/40">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
            {t("settings.active_status")}
          </span>
        </div>

        <div className="p-6 flex items-center gap-4">
          <div className="w-14 h-14 rounded-full bg-gradient-to-br from-indigo-500 to-indigo-700 text-white font-bold text-lg flex items-center justify-center shadow-inner tracking-wider">
            {usernameInitials}
          </div>
          <div className="space-y-1">
            <div className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              {settings?.username || "Authenticated Operator"}
              <span className="text-[11px] font-normal px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                {t("settings.operator_badge")}
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {t("settings.account_note")}
            </p>
          </div>
        </div>
      </div>

      {/* AI Model Selection Card */}
      <div className="bg-white dark:bg-[#0B0F19] border border-slate-200 dark:border-slate-800 rounded-xl shadow-sm overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800/70 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-violet-50 dark:bg-violet-950/50 flex items-center justify-center text-violet-600 dark:text-violet-400">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                {currentLang === "en" ? "AI Model (OpenAI)" : "Модель нейросети (OpenAI)"}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {currentLang === "en"
                  ? "Used for AI titles, category prediction, and attribute extraction"
                  : "Используется для ИИ-названий, подбора категорий и извлечения атрибутов"}
              </p>
            </div>
          </div>

          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-mono font-medium bg-slate-100 dark:bg-slate-800/80 text-slate-700 dark:text-slate-300 border border-slate-200/80 dark:border-slate-700/60">
            {settings?.ai_model_preset || "gpt-4o-mini"}
          </span>
        </div>

        <div className="p-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {(
              settings?.available_ai_models && settings.available_ai_models.length > 0
                ? settings.available_ai_models
                : [
                    {
                      id: "gpt-4o-mini",
                      label: "GPT-4o mini",
                      model: "gpt-4o-mini",
                      reasoning_effort: null,
                      description: "Быстрая базовая модель без скрытых reasoning-токенов.",
                    },
                    {
                      id: "gpt-6-luna:medium",
                      label: "GPT-6 Luna (Medium)",
                      model: "gpt-6-luna",
                      reasoning_effort: "medium",
                      description: "GPT-6 Luna со средним уровнем рассуждения (reasoning: medium).",
                    },
                  ]
            ).map((opt) => {
              const isSelected = (settings?.ai_model_preset || "gpt-4o-mini") === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={savingModel}
                  onClick={() => handleModelChange(opt.id)}
                  className={`flex items-start justify-between gap-3 p-4 rounded-xl border text-left transition-all cursor-pointer disabled:opacity-60 ${
                    isSelected
                      ? "border-indigo-500 bg-indigo-50/40 dark:bg-indigo-950/30 ring-1 ring-indigo-500/40"
                      : "border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 bg-slate-50/50 dark:bg-slate-900/30"
                  }`}
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-slate-900 dark:text-white">
                        {opt.label}
                      </span>
                      {opt.reasoning_effort ? (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-mono uppercase bg-violet-100 dark:bg-violet-950/60 text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-800/50">
                          {opt.reasoning_effort}
                        </span>
                      ) : null}
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                      {opt.description}
                    </p>
                  </div>
                  <div
                    className={`mt-0.5 w-5 h-5 rounded-full flex items-center justify-center shrink-0 border ${
                      isSelected
                        ? "bg-indigo-600 border-indigo-600 text-white"
                        : "border-slate-300 dark:border-slate-700"
                    }`}
                  >
                    {isSelected ? <CheckCircle2 className="w-3.5 h-3.5" /> : null}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* AI Automation Integration Card */}
      <div className="bg-white dark:bg-[#0B0F19] border border-slate-200 dark:border-slate-800 rounded-xl shadow-sm overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800/70 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-indigo-50 dark:bg-indigo-950/50 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                {t("settings.openai_title")}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {t("settings.openai_desc")}
              </p>
            </div>
          </div>

          {settings?.has_openai_key ? (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border border-emerald-200/60 dark:border-emerald-800/40">
              <CheckCircle2 className="w-3.5 h-3.5" />
              {t("settings.openai_active")}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-400 border border-amber-200/60 dark:border-amber-800/40">
              <AlertCircle className="w-3.5 h-3.5" />
              {t("settings.openai_not_configured")}
            </span>
          )}
        </div>

        <div className="p-6 space-y-6">
          {/* Key Status Banner */}
          {settings?.has_openai_key ? (
            <div className="p-4 rounded-lg bg-slate-50 dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-700/60 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-center text-slate-600 dark:text-slate-300">
                  <KeyRound className="w-4 h-4 text-indigo-500" />
                </div>
                <div>
                  <div className="text-xs font-semibold text-slate-900 dark:text-white">
                    {t("settings.openai_active")}
                  </div>
                  <div className="text-xs font-mono text-slate-500 dark:text-slate-400">
                    {settings.openai_api_key_masked}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleCheckKey}
                  disabled={checkingKey}
                  className="h-8 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-850 border-slate-200 dark:border-slate-700"
                >
                  <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${checkingKey ? "animate-spin" : ""}`} />
                  {checkingKey ? t("settings.checking_key") : t("settings.check_key_btn")}
                </Button>

                <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
                  <DialogTrigger
                    render={
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-8 text-xs text-rose-600 dark:text-rose-400 hover:text-rose-700 hover:bg-rose-50 dark:hover:bg-rose-950/30 border-rose-200 dark:border-rose-900/60"
                      >
                        <Trash2 className="w-3.5 h-3.5 mr-1.5" />
                        {t("settings.openai_delete_btn")}
                      </Button>
                    }
                  />
                <DialogContent className="bg-white dark:bg-[#0B0F19] border border-slate-200 dark:border-slate-800">
                  <DialogHeader>
                    <DialogTitle className="text-base font-semibold text-slate-900 dark:text-white">
                      {t("settings.delete_dialog_title")}
                    </DialogTitle>
                    <DialogDescription className="text-sm text-slate-500 dark:text-slate-400">
                      {t("settings.delete_dialog_desc")}
                    </DialogDescription>
                  </DialogHeader>
                  <DialogFooter className="gap-2 sm:gap-0">
                    <Button
                      variant="outline"
                      onClick={() => setDeleteDialogOpen(false)}
                      className="h-9 text-xs"
                    >
                      {t("common.cancel")}
                    </Button>
                    <Button
                      onClick={handleDeleteKey}
                      className="h-9 text-xs bg-rose-600 hover:bg-rose-700 text-white ml-2"
                    >
                      {t("settings.delete_confirm")}
                    </Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
            </div>
          </div>
          ) : (
            <div className="p-4 rounded-lg bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200/70 dark:border-amber-900/40 flex items-start gap-3">
              <Info className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="text-xs text-amber-800 dark:text-amber-300/90 leading-relaxed">
                {t("settings.fallback_notice")}
              </div>
            </div>
          )}

          {/* Key Input Section */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <label
                htmlFor="openai_api_key_field"
                className="text-xs font-semibold uppercase tracking-wider text-slate-700 dark:text-slate-300 flex items-center gap-1.5"
              >
                <Lock className="w-3 h-3 text-slate-400" />
                {settings?.has_openai_key ? t("settings.replace_key") : t("settings.enter_key")}
              </label>
              <span className="text-[11px] text-slate-400">
                {t("settings.never_shared")}
              </span>
            </div>

            <div className="relative">
              <Input
                id="openai_api_key_field"
                name="openai_api_key_field"
                type={showApiKey ? "text" : "password"}
                placeholder={
                  settings?.has_openai_key
                    ? t("settings.openai_placeholder_replace")
                    : t("settings.openai_placeholder")
                }
                autoComplete="new-password"
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                className="pr-10 font-mono text-xs bg-slate-50 dark:bg-slate-850 border-slate-200 dark:border-slate-700 h-10 focus-visible:ring-indigo-500"
              />
              <button
                type="button"
                onClick={() => setShowApiKey(!showApiKey)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition-colors"
                aria-label={showApiKey ? "Hide key" : "Show key"}
              >
                {showApiKey ? (
                  <EyeOff className="w-4 h-4" />
                ) : (
                  <Eye className="w-4 h-4" />
                )}
              </button>
            </div>

            <div className="rounded-lg p-3 bg-slate-50 dark:bg-slate-800/30 border border-slate-100 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400 space-y-1">
              <div className="flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-300">
                <ShieldCheck className="w-3.5 h-3.5 text-indigo-500" />
                {t("settings.sec_title")}
              </div>
              <p>
                {t("settings.sec_body")}
              </p>
            </div>

            {/* Key Diagnostic Result Banner */}
            {keyStatusResult && (
              <div
                className={`p-4 rounded-xl border transition-all ${
                  keyStatusResult.status === "active"
                    ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-900 dark:text-emerald-200"
                    : keyStatusResult.status === "exhausted"
                    ? "bg-rose-500/10 border-rose-500/30 text-rose-900 dark:text-rose-200"
                    : "bg-amber-500/10 border-amber-500/30 text-amber-900 dark:text-amber-200"
                }`}
              >
                <div className="flex items-start gap-3">
                  {keyStatusResult.status === "active" ? (
                    <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0 mt-0.5" />
                  ) : (
                    <AlertCircle className="w-5 h-5 text-rose-500 shrink-0 mt-0.5" />
                  )}
                  <div className="space-y-2 flex-1 text-xs">
                    <div className="font-semibold text-sm">
                      {keyStatusResult.status === "active"
                        ? "Соединение с OpenAI успешно и баланс активен!"
                        : keyStatusResult.status === "exhausted"
                        ? "Баланс OpenAI исчерпан (credit_balance_exhausted)"
                        : (keyStatusResult.message || "Статус ключа OpenAI")}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-2.5 rounded-lg bg-black/5 dark:bg-black/20 font-mono text-[11px]">
                      {keyStatusResult.email && (
                        <div>
                          <span className="opacity-60">Email: </span>
                          <span className="font-semibold">{keyStatusResult.email}</span>
                        </div>
                      )}
                      {keyStatusResult.organization && (
                        <div>
                          <span className="opacity-60">Организация: </span>
                          <span className="font-semibold">{keyStatusResult.organization}</span>
                        </div>
                      )}
                      <div>
                        <span className="opacity-60">Spend Limit проекта: </span>
                        <span className="font-semibold">
                          {keyStatusResult.has_spend_limit ? "Включен (активен лимит)" : "Не ограничен"}
                        </span>
                      </div>
                    </div>

                    {keyStatusResult.status === "exhausted" && (
                      <div className="space-y-1.5 pt-1 text-slate-700 dark:text-slate-300">
                        <div className="font-medium text-slate-900 dark:text-white">
                          Почему OpenAI сообщает об отсутствии баланса:
                        </div>
                        <ul className="list-disc pl-4 space-y-1 text-[11px] leading-relaxed">
                          <li>
                            <strong>Организация vs Личный профиль:</strong> Ключ привязан к организации{" "}
                            <strong>{keyStatusResult.organization || "XLMOEBEL"}</strong>. Если баланс пополнен в личном профиле (Personal), API организации не имеет к нему доступа.
                          </li>
                          <li>
                            <strong>Лимит расходов проекта (Spend Limit):</strong> В OpenAI Projects включен лимит расходов. Проверьте{" "}
                            <a
                              href="https://platform.openai.com/settings/organization/limits"
                              target="_blank"
                              rel="noopener noreferrer"
                              className="underline text-indigo-500 hover:text-indigo-400 inline-flex items-center gap-0.5"
                            >
                              Limits в панели OpenAI <ExternalLink className="w-3 h-3" />
                            </a>
                          </li>
                          <li>
                            <strong>ChatGPT Plus ($20) vs API баланс:</strong> Подписка ChatGPT Plus не пополняет баланс API platform.openai.com.
                          </li>
                          <li>
                            <strong>Если вы пополнили баланс и создали новый API ключ:</strong> вставьте его в поле выше и нажмите &quot;Сохранить настройки&quot;.
                          </li>
                        </ul>
                        <div className="pt-1.5">
                          <a
                            href="https://platform.openai.com/settings/organization/billing/overview"
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-medium text-xs transition-colors"
                          >
                            Открыть Billing OpenAI <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="px-6 py-3.5 bg-slate-50/80 dark:bg-slate-800/40 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <span className="text-xs text-slate-400">
            {inputValue.trim()
              ? t("settings.unsaved_buffer")
              : t("settings.all_up_to_date")}
          </span>
          <div className="flex items-center gap-2">
            {(settings?.has_openai_key || inputValue.trim()) && (
              <Button
                variant="outline"
                onClick={handleCheckKey}
                disabled={checkingKey || saving}
                className="h-9 px-3.5 text-xs text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${checkingKey ? "animate-spin" : ""}`} />
                {checkingKey ? t("settings.checking_key") : t("settings.check_key_btn")}
              </Button>
            )}
            <Button
              onClick={handleSave}
              disabled={saving || !inputValue.trim()}
              className="h-9 px-5 bg-indigo-600 hover:bg-indigo-700 text-white font-medium text-xs shadow-sm transition-colors"
            >
              <Save className="w-3.5 h-3.5 mr-1.5" />
              {saving ? t("common.saving") : t("settings.openai_save_btn")}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

