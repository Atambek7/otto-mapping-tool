"use client";

import { useState } from "react";
import { CalendarClock, CircleSlash, Clock3, FlaskConical } from "lucide-react";
import { ApiState } from "@/components/api-state";
import { WorkflowStepper } from "@/components/workflow-stepper";
import { ProductionDripWorkspace } from "@/components/restart-queue/production-drip-workspace";
import { getOttoRestartMode } from "@/features/runtime-mode";
import { useRestartAccount } from "@/features/state/restart-account";
import { QueueWorkspace } from "@/components/restart-queue/queue-workspace";
import { useLocaleText } from "@/features/i18n";

type QueueTab = "queue" | "scheduler";

function SchedulerPanel() {
  const { tr } = useLocaleText();
  const { account } = useRestartAccount();
  return <div className="scheduler-panel">
    <div className="scheduler-demo-note"><FlaskConical size={17} /><span><strong>{tr("Планировщик недоступен", "Scheduler unavailable")}</strong> {tr("В текущем OttoRestart API нет настроек расписания, фоновых запусков или журнала планировщика. Ниже показана отключённая структура экрана.", "The current OttoRestart API does not expose scheduler settings, background runs, or scheduler logs. Shown below is a disabled layout preview.")}</span></div>
    <div className="scheduler-account-grid">{(["JV", "XL"] as const).map((value) => <article className={`scheduler-account-card${account === value ? " selected" : ""}`} key={value}><div className="scheduler-account-heading"><span className="scheduler-account-mark">{value}</span><div><strong>{tr("Аккаунт", "Account")} {value}</strong><small>{account === value ? tr("Выбран в OttoRestart", "Selected in OttoRestart") : tr("Доступен через переключатель аккаунта", "Available via account switcher")}</small></div><span className="scheduler-disabled-status"><i /> {tr("Не настроен", "Not configured")}</span></div><div className="scheduler-settings-list"><div><CalendarClock size={15} /><span>{tr("Ежедневный поиск", "Daily scan")}</span><strong>{tr("Недоступно", "Unavailable")}</strong></div><div><Clock3 size={15} /><span>{tr("Время запуска", "Run time")}</span><strong>—</strong></div><div><CircleSlash size={15} /><span>{tr("Автоматическая обработка", "Automatic processing")}</span><strong>{tr("Отключена", "Disabled")}</strong></div></div><button className="demo-button" type="button" disabled title={tr("API планировщика не реализован", "Scheduler API not implemented")}>{tr("Настроить расписание", "Configure schedule")}</button></article>)}</div>
    <div className="scheduler-history"><div><h2>{tr("Предстоящие задачи", "Upcoming tasks")}</h2><p>{tr("Запланированные запуски появятся после подключения backend-планировщика.", "Scheduled runs will appear once the backend scheduler is wired.")}</p></div><ApiState kind="unavailable" title={tr("Нет данных планировщика", "No scheduler data")} description={tr("Реальных или demo-запусков по расписанию сейчас нет.", "There are currently no real or demo scheduled runs.")} /></div>
  </div>;
}

function DemoQueueSchedulerWorkspace() {
  const { tr } = useLocaleText();
  const [tab, setTab] = useState<QueueTab>("queue");
  return <section className="page-section queue-scheduler-page">
    <div className="page-heading"><div><div className="eyebrow">{tr("ПУБЛИКАЦИЯ И РАСПИСАНИЕ", "PUBLISHING & SCHEDULE")}</div><h1>{tr("Очередь и планировщик", "Queue & Scheduler")}</h1><p>{tr("Проверка только в локальном dry-run. Публикация и фоновые запуски отключены.", "Local dry-run check only. Publishing and background runs are disabled.")}</p></div><span className="phase-chip"><span /> {tr("DEMO · локальная симуляция", "DEMO · local simulation")}</span></div>
    <WorkflowStepper active="queue" />
    <div className="queue-scheduler-tabs" role="tablist" aria-label={tr("Очередь или планировщик", "Queue or scheduler")}>
      <button type="button" role="tab" aria-selected={tab === "queue"} onClick={() => setTab("queue")}>{tr("Очередь Restart", "Restart queue")}</button>
      <button type="button" role="tab" aria-selected={tab === "scheduler"} onClick={() => setTab("scheduler")}>{tr("Планировщик", "Scheduler")}</button>
    </div>
    {tab === "queue" ? <QueueWorkspace compact /> : <SchedulerPanel />}
  </section>;
}

export function QueueSchedulerWorkspace() {
  const { tr } = useLocaleText();
  const mode = getOttoRestartMode();
  if (mode === "PRODUCTION") return <ProductionDripWorkspace />;
  if (mode === "DEMO") return <DemoQueueSchedulerWorkspace />;
  return <section className="page-section queue-scheduler-page">
    <div className="page-heading"><div><div className="eyebrow">OTTORESTART · DRIP FEED</div><h1>{tr("Очередь и расписание", "Queue & Schedule")}</h1></div></div>
    <ApiState kind="unavailable" title={tr("Очередь недоступна в текущем режиме", "Queue unavailable in current mode")} description={tr(`Режим ${mode} не читает production batches и не переключается на DEMO.`, `Mode ${mode} does not read production batches and does not switch to DEMO.`)} />
  </section>;
}
