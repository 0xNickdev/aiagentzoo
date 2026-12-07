import { useState } from "react";
import { t } from "../../i18n";
import { ZOOAGENCY_MINT } from "../../links";

/** The $ZOOAGENCY address with a copy button; falls back to selecting the text where the clipboard is refused. */
export function CopyCa({ id }: { id: string }) {
  const [state, setState] = useState<"Copy" | "Copied" | "Selected">("Copy");
  const copy = () => {
    const ok = () => {
      setState("Copied");
      setTimeout(() => setState("Copy"), 1600);
    };
    const sel = () => {
      const el = document.getElementById(id);
      if (!el) return;
      const range = document.createRange();
      range.selectNodeContents(el);
      const s = getSelection();
      s?.removeAllRanges();
      s?.addRange(range);
      setState("Selected");
    };
    try {
      navigator.clipboard.writeText(ZOOAGENCY_MINT).then(ok, sel);
    } catch {
      sel();
    }
  };
  return (
    <div className="x-carow">
      <code id={id}>{ZOOAGENCY_MINT}</code>
      <button type="button" className={`x-copy ${state === "Copied" ? "ok" : ""}`} onClick={copy}>
        {t(state)}
      </button>
    </div>
  );
}
