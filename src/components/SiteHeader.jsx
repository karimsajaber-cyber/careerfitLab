import { House, ScanSearch, UserRound } from "lucide-react";

const NAV_ITEMS = [
  { key: "home", href: "/", icon: House, en: "Home", ar: "الرئيسية" },
  { key: "job-analysis", href: "/job-analysis", icon: ScanSearch, en: "Job Analysis", ar: "تحليل وظيفة" },
  { key: "career-profile", href: "/career-profile", icon: UserRound, en: "My Application", ar: "طلبي" },
];

// Shared floating navbar. `active` marks the current route; `children` adds
// page-specific controls (e.g. the development session reset).
export default function SiteHeader({ language = "ar", active = null, onLanguageChange, children }) {
  const isArabic = language === "ar";
  return (
    <header className="site-header">
      <a className="brand" href="/" aria-label="CareerFit Lab">
        <b aria-hidden="true">CL</b>
        <span>CareerFit Lab</span>
      </a>
      <nav className="site-nav" aria-label={isArabic ? "التنقل الرئيسي" : "Main navigation"}>
        {NAV_ITEMS.map(({ key, href, icon: Icon, en, ar }) => (
          <a key={key} className="site-nav__link" href={href} aria-current={active === key ? "page" : undefined} title={isArabic ? ar : en}>
            <Icon size={16} strokeWidth={2} aria-hidden="true" />
            <span>{isArabic ? ar : en}</span>
          </a>
        ))}
      </nav>
      <div className="site-header__actions">
        {children}
        <div className="lang-toggle" role="group" aria-label={isArabic ? "اللغة" : "Language"}>
          <button type="button" aria-pressed={!isArabic} onClick={() => isArabic && onLanguageChange?.("en")} lang="en">EN</button>
          <button type="button" aria-pressed={isArabic} onClick={() => !isArabic && onLanguageChange?.("ar")} lang="ar">عربي</button>
        </div>
      </div>
    </header>
  );
}
