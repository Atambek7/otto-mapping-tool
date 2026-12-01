"use client";

import Link from "next/link";
import Image from "next/image";
import { ChevronDown, Layers } from "lucide-react";
import { useLocaleText } from "@/features/i18n";
import logoRed from "@/components/demo/images/otto-logo_red.png";
import logoBrown from "@/components/demo/images/otto_log_brown.png";

export function ProductSwitcher() {
  const { tr } = useLocaleText();
  return (
    <details className="product-switcher product-switcher-centered" suppressHydrationWarning>
      <summary aria-label={tr("Выбрать продукт", "Switch product")}>
        <div className="product-brand-center">
          <div className="product-logo-wrap">
            <Image
              src={logoRed}
              alt="OTTO Restart"
              className="brand-logo-img logo-dark"
              width={116}
              height={32}
              priority
            />
            <Image
              src={logoBrown}
              alt="OTTO Restart"
              className="brand-logo-img logo-light"
              width={116}
              height={32}
              priority
            />
          </div>
          <small className="product-tagline">Restart 3/12M</small>
        </div>
        <ChevronDown className="product-chevron" size={14} />
      </summary>
      <div className="product-menu">
        <Link href="/" className="product-choice selected">
          <span className="product-choice-logo">
            <Image
              src={logoRed}
              alt=""
              className="brand-menu-logo logo-dark"
              width={38}
              height={19}
            />
            <Image
              src={logoBrown}
              alt=""
              className="brand-menu-logo logo-light"
              width={38}
              height={19}
            />
          </span>
          <span><strong>OttoRestart</strong><small>{tr("Управление Restart 3/12M", "Restart 3/12M Management")}</small></span>
        </Link>
        <a href="/dashboard" className="product-choice">
          <span className="product-choice-logo"><Layers size={15} /></span>
          <span><strong>OttoFlow</strong><small>{tr("Операции и экспорт", "Operations & Export")}</small></span>
        </a>
      </div>
    </details>
  );
}
