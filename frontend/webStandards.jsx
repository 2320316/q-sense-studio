import React, {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

/* -------------------------------------------------------------------------- */
/* 1. Theme Controller (dark-mode & dark-mode-toggle)                         */
/* -------------------------------------------------------------------------- */

const STORAGE_KEY = "color-scheme";

function readStoredScheme() {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

function writeMetaScheme(mode) {
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) {
    meta.content = mode === "light" || mode === "dark" ? mode : "light dark";
  }
}

export function useColorScheme() {
  const [scheme, setSchemeState] = useState(readStoredScheme);
  const [osDark, setOsDark] = useState(() =>
    typeof window !== "undefined" && window.matchMedia
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
      : false,
  );

  useEffect(() => {
    writeMetaScheme(scheme);
  }, [scheme]);

  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!mq) return undefined;
    // Only updates the displayed "System (Currently ...)" label; never deletes a stored override.
    const onChange = (e) => setOsDark(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const onStorage = (e) => {
      if (e.key === STORAGE_KEY) {
        const next = e.newValue === "light" || e.newValue === "dark" ? e.newValue : "system";
        setSchemeState(next);
        writeMetaScheme(next);
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const setScheme = useCallback((next) => {
    const normalized = next === "light" || next === "dark" ? next : "system";
    try {
      if (normalized === "system") localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, normalized);
    } catch {
      // Storage blocked; still apply for current session
    }
    writeMetaScheme(normalized);
    setSchemeState(normalized);
  }, []);

  return {
    scheme,
    setScheme,
    osScheme: osDark ? "dark" : "light",
    resolvedScheme: scheme === "system" ? (osDark ? "dark" : "light") : scheme,
  };
}

/* -------------------------------------------------------------------------- */
/* 2. Top-Layer Exit & ModalDialog (dialog & animate-to-from-top-layer)       */
/* -------------------------------------------------------------------------- */

let supportsDisplayTransition;
function canTransitionDisplay() {
  if (supportsDisplayTransition !== undefined) return supportsDisplayTransition;
  if (
    !window.CSS?.supports?.("transition-behavior", "allow-discrete") ||
    !document.body
  ) {
    return false;
  }
  const probe = document.createElement("div");
  probe.style.cssText =
    "transition: display 1s allow-discrete !important; display: block;";
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = "none";
  supportsDisplayTransition = getComputedStyle(probe).display === "block";
  probe.remove();
  return supportsDisplayTransition;
}

function supportsTopLayerExit() {
  return Boolean(window.CSS?.supports?.("overlay", "auto") && canTransitionDisplay());
}

async function closeTopLayer(dialog, reason = "") {
  if (!dialog || !dialog.open) return;
  if (!supportsTopLayerExit()) {
    dialog.setAttribute("data-closing", "");
    const animations = dialog.getAnimations({ subtree: true });
    if (animations.length > 0) {
      await Promise.race([
        Promise.allSettled(animations.map((a) => a.finished)),
        new Promise((r) => setTimeout(r, 2000)),
      ]);
    }
    if (!dialog.hasAttribute("data-closing")) return;
    dialog.removeAttribute("data-closing");
  }
  if (dialog.open) dialog.close(reason);
}

export function ModalDialog({
  open,
  onClose,
  title,
  closedBy = "any",
  wide = false,
  children,
}) {
  const ref = useRef(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.removeAttribute("data-closing");
      dialog.showModal();
    } else if (!open && dialog.open) {
      closeTopLayer(dialog);
    }
  }, [open]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;

    const onCancel = (e) => {
      e.preventDefault();
      if (closedBy === "none") return;
      closeTopLayer(dialog);
    };

    const onNativeClose = () => {
      const value = dialog.returnValue || "";
      dialog.returnValue = "";
      dialog.removeAttribute("data-closing");
      onClose?.(value);
    };

    dialog.addEventListener("cancel", onCancel);
    dialog.addEventListener("close", onNativeClose);

    // Fallback for browsers lacking HTMLDialogElement.prototype.closedBy
    let cleanupOutside = null;
    if (closedBy === "any" && !("closedBy" in HTMLDialogElement.prototype)) {
      const outside = (e) => {
        const r = dialog.getBoundingClientRect();
        return (
          e.clientX < r.left ||
          e.clientX > r.right ||
          e.clientY < r.top ||
          e.clientY > r.bottom
        );
      };
      let pressedOutside = false;
      const onDown = (e) => {
        pressedOutside = outside(e);
      };
      const onUp = (e) => {
        if (pressedOutside && outside(e)) closeTopLayer(dialog);
        pressedOutside = false;
      };
      dialog.addEventListener("pointerdown", onDown);
      dialog.addEventListener("pointerup", onUp);
      cleanupOutside = () => {
        dialog.removeEventListener("pointerdown", onDown);
        dialog.removeEventListener("pointerup", onUp);
      };
    }

    return () => {
      dialog.removeEventListener("cancel", onCancel);
      dialog.removeEventListener("close", onNativeClose);
      cleanupOutside?.();
    };
  }, [closedBy, onClose]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      className={wide ? "modal-dialog modal-wide" : "modal-dialog"}
      {...({ closedby: closedBy })}
    >
      <div className="modal-surface">
        <header className="modal-header">
          <h1 id={titleId}>{title}</h1>
          <button
            type="button"
            className="secondary modal-close"
            onClick={() => closeTopLayer(ref.current, "close")}
            aria-label={`Close ${title}`}
          >
            ✕
          </button>
        </header>
        <div className="modal-body">{children}</div>
      </div>
    </dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* 3. Responsive Table (responsive-table)                                     */
/* -------------------------------------------------------------------------- */

export function ResponsiveTable({
  caption,
  headers,
  rows,
  rowHeaderIndex = 0,
  empty = "No rows available.",
}) {
  const captionId = useId();
  if (!rows || !rows.length) {
    return <p className="empty">{empty}</p>;
  }
  const labelVars = Object.fromEntries(
    headers.map((h, i) => [`--label-${i + 1}`, `"${String(h).replace(/"/g, '\\"')}"`]),
  );
  return (
    <div
      tabIndex={0}
      role="region"
      aria-labelledby={captionId}
      className="table-wrapper"
    >
      <table style={labelVars}>
        <caption id={captionId} className="visually-hidden">
          {caption}
        </caption>
        <thead>
          <tr>
            {headers.map((h, i) => (
              <th key={i} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((cells, rIdx) => (
            <tr key={rIdx}>
              {cells.map((cell, cIdx) =>
                cIdx === rowHeaderIndex ? (
                  <th key={cIdx} scope="row">
                    {cell}
                  </th>
                ) : (
                  <td key={cIdx}>{cell}</td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 4. Accessible Scrollable Tabs (tabs)                                       */
/* -------------------------------------------------------------------------- */

export function Tabs({ label, items, value, onChange }) {
  const baseId = useId();
  const listRef = useRef(null);
  const tabRefs = useRef([]);
  const panelRefs = useRef([]);

  const activeIdx = Math.max(
    0,
    items.findIndex((it) => it.id === value),
  );
  const activeItem = items[activeIdx] || items[0];

  // Fallback scroll edge hints when animation-timeline: scroll() is unsupported
  useEffect(() => {
    const scroller = listRef.current;
    if (!scroller || CSS.supports?.("animation-timeline", "scroll()")) return undefined;
    const first = scroller.firstElementChild;
    const last = scroller.lastElementChild;
    if (!first || !last) return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const { target, intersectionRatio } of entries) {
          if (target === first) {
            scroller.classList.toggle("more-start", intersectionRatio < 1);
          }
          if (target === last) {
            scroller.classList.toggle("more-end", intersectionRatio < 1);
          }
        }
      },
      { root: scroller, threshold: 1, rootMargin: "1px" },
    );
    observer.observe(first);
    observer.observe(last);
    return () => observer.disconnect();
  }, [items.length]);

  // Sync hidden="until-found" and listen for find-in-page beforematch
  useEffect(() => {
    const cleanups = [];
    items.forEach((it, idx) => {
      const panel = panelRefs.current[idx];
      if (!panel) return;
      if (it.id === activeItem?.id) {
        panel.removeAttribute("hidden");
      } else {
        panel.setAttribute("hidden", "until-found");
      }
      const onMatch = () => onChange(it.id);
      panel.addEventListener("beforematch", onMatch);
      cleanups.push(() => panel.removeEventListener("beforematch", onMatch));
    });
    return () => cleanups.forEach((fn) => fn());
  }, [items, activeItem?.id, onChange]);

  const selectTab = (nextIdx, moveFocus = false) => {
    const clamped = (nextIdx + items.length) % items.length;
    const target = items[clamped];
    if (!target) return;
    onChange(target.id);
    const el = tabRefs.current[clamped];
    if (el) {
      if (moveFocus) el.focus();
      el.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  };

  const onKeyDown = (e) => {
    if (e.key === "ArrowRight") {
      e.preventDefault();
      selectTab(activeIdx + 1, true);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      selectTab(activeIdx - 1, true);
    } else if (e.key === "Home") {
      e.preventDefault();
      selectTab(0, true);
    } else if (e.key === "End") {
      e.preventDefault();
      selectTab(items.length - 1, true);
    }
  };

  return (
    <div className="tabs-shell">
      <div
        ref={listRef}
        className="tablist scroller"
        role="tablist"
        aria-label={label}
        onKeyDown={onKeyDown}
        {...({ focusgroup: "tablist nomemory" })}
      >
        {items.map((it, idx) => {
          const isSelected = it.id === activeItem?.id;
          return (
            <button
              key={it.id}
              ref={(el) => {
                tabRefs.current[idx] = el;
              }}
              type="button"
              role="tab"
              id={`${baseId}-tab-${it.id}`}
              aria-selected={isSelected}
              tabIndex={isSelected ? 0 : -1}
              {...(isSelected ? { focusgroupstart: "" } : {})}
              onClick={() => selectTab(idx, false)}
            >
              {it.label}
            </button>
          );
        })}
      </div>
      <div className="tabpanel-stack">
        {items.map((it, idx) => {
          const isSelected = it.id === activeItem?.id;
          return (
            <div
              key={it.id}
              ref={(el) => {
                panelRefs.current[idx] = el;
              }}
              role="tabpanel"
              aria-labelledby={`${baseId}-tab-${it.id}`}
              tabIndex={isSelected ? 0 : undefined}
              className="tabpanel"
            >
              <div className="tab-panel-inner">{it.render()}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 5. Form Validation After Interaction (validate-input-after-interaction)    */
/* -------------------------------------------------------------------------- */

let globalAnnouncer = null;
let announceTimer = null;
let announcedField = null;

function getAnnouncer() {
  if (globalAnnouncer && document.body.contains(globalAnnouncer)) {
    return globalAnnouncer;
  }
  globalAnnouncer = document.createElement("div");
  globalAnnouncer.setAttribute("aria-live", "polite");
  globalAnnouncer.className = "visually-hidden";
  document.body.appendChild(globalAnnouncer);
  return globalAnnouncer;
}

function linkError(el, shown) {
  const errorId = el.dataset.error;
  if (!errorId) return;
  const ids = (el.getAttribute("aria-describedby") || "")
    .split(/\s+/)
    .filter((id) => id && id !== errorId);
  if (shown) ids.push(errorId);
  if (ids.length) el.setAttribute("aria-describedby", ids.join(" "));
  else el.removeAttribute("aria-describedby");
}

function announceError(el) {
  const errorEl = el.dataset.error
    ? document.getElementById(el.dataset.error)
    : null;
  if (!errorEl) return;
  const announcer = getAnnouncer();
  const labelText = el.labels?.[0]?.textContent?.trim() || "";
  clearTimeout(announceTimer);
  announcer.textContent = "";
  announcedField = el;
  announceTimer = setTimeout(() => {
    announcer.textContent =
      (labelText ? `${labelText}: ` : "") + errorEl.textContent.trim();
  }, 500);
}

export function useFormValidation(formRef) {
  useEffect(() => {
    const form = formRef.current;
    if (!form) return undefined;

    const nativeUserInvalid = CSS.supports?.("selector(:user-invalid)");
    const dirtyState = new WeakMap();
    const flagged = new WeakSet();
    const announced = new WeakSet();

    const syncField = (el, shouldAnnounce = false) => {
      if (!el?.matches?.("input, select, textarea")) return;
      const isInvalid = nativeUserInvalid
        ? el.matches(":user-invalid")
        : el.classList.contains("user-invalid-fallback");

      if (isInvalid) {
        if (shouldAnnounce && !announced.has(el)) {
          announceError(el);
          announced.add(el);
        }
        el.setAttribute("aria-invalid", "true");
        linkError(el, true);
        flagged.add(el);
      } else if (flagged.has(el) || el.getAttribute("aria-invalid") !== "true") {
        el.setAttribute("aria-invalid", "false");
        linkError(el, false);
        flagged.delete(el);
        announced.delete(el);
        if (announcedField === el) {
          clearTimeout(announceTimer);
          getAnnouncer().textContent = "";
        }
      }
    };

    form.querySelectorAll("input, select, textarea").forEach((el) => syncField(el));

    const updateFallback = (el) => {
      if (nativeUserInvalid || !el.checkValidity) return;
      const valid = el.validity.valid;
      el.classList.toggle("user-invalid-fallback", !valid);
      el.classList.toggle("user-valid-fallback", valid);
    };

    const onBlur = (e) => {
      const el = e.target;
      if (!el.matches?.("input, select, textarea")) return;
      if (!nativeUserInvalid) {
        const st = dirtyState.get(el) || { interacted: false, blurred: false };
        st.blurred = true;
        dirtyState.set(el, st);
        if (st.interacted) updateFallback(el);
      }
      syncField(el, true);
    };

    const onInput = (e) => {
      const el = e.target;
      if (!el.matches?.("input, select, textarea")) return;
      if (!nativeUserInvalid) {
        const st = dirtyState.get(el) || { interacted: false, blurred: false };
        st.interacted = true;
        dirtyState.set(el, st);
        if (st.blurred) updateFallback(el);
      }
      if (el.hasAttribute("aria-invalid")) syncField(el, false);
    };

    const onChange = (e) => {
      const el = e.target;
      if (!el.matches?.("input, select, textarea")) return;
      if (!nativeUserInvalid) {
        dirtyState.set(el, { interacted: true, blurred: true });
        updateFallback(el);
      }
      syncField(el, true);
    };

    const onInvalid = (e) => {
      const el = e.target;
      if (!nativeUserInvalid) {
        dirtyState.set(el, { interacted: true, blurred: true });
        updateFallback(el);
      }
      announced.add(el);
      syncField(el, false);
    };

    const onReset = () => {
      setTimeout(() => {
        [...form.elements].forEach((el) => {
          dirtyState.delete(el);
          el.classList?.remove("user-invalid-fallback", "user-valid-fallback");
          syncField(el, false);
        });
      });
    };

    form.addEventListener("blur", onBlur, true);
    form.addEventListener("input", onInput);
    form.addEventListener("change", onChange, true);
    form.addEventListener("invalid", onInvalid, true);
    form.addEventListener("reset", onReset, true);

    return () => {
      form.removeEventListener("blur", onBlur, true);
      form.removeEventListener("input", onInput);
      form.removeEventListener("change", onChange, true);
      form.removeEventListener("invalid", onInvalid, true);
      form.removeEventListener("reset", onReset, true);
    };
  }, [formRef]);
}

export function FieldError({ id, children }) {
  return (
    <div id={id} className="error-msg">
      <span role="img" aria-label="Error">
        ✕
      </span>{" "}
      {children}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 6. Same-Document View Transitions (same-document-transitions)              */
/* -------------------------------------------------------------------------- */

export function navigateWithTransition(updateFn) {
  const focusHeading = () => {
    const heading = document.getElementById("page-heading");
    if (heading) heading.focus({ preventScroll: true });
  };

  if (!document.startViewTransition) {
    flushSync(() => updateFn());
    requestAnimationFrame(focusHeading);
    return;
  }

  const transition = document.startViewTransition(() => {
    flushSync(() => updateFn());
  });
  transition.finished.finally(() => {
    focusHeading();
  });
}

/* -------------------------------------------------------------------------- */
/* 7. Accessible Context Menu Row (context-menu & menu guides)                */
/* -------------------------------------------------------------------------- */

const supportsAnchorPositioning = () =>
  typeof window !== "undefined" && Boolean(window.CSS?.supports?.("position-area: block-end"));

const supportsNativeFocusGroup = () =>
  typeof HTMLElement !== "undefined" && "focusGroup" in HTMLElement.prototype;

const supportsNativePopover = () =>
  typeof HTMLElement !== "undefined" && "showPopover" in HTMLElement.prototype;

function positionContextMenu(menu, targetEl, cursorPoint) {
  if (!menu) return;
  const useAnchor = !cursorPoint && supportsAnchorPositioning() && targetEl;
  if (useAnchor) {
    menu.style.left = "";
    menu.style.top = "";
    menu.style.positionAnchor = "";
    return;
  }
  const rect = menu.getBoundingClientRect();
  const baseRect = !cursorPoint && targetEl ? targetEl.getBoundingClientRect() : null;
  const rawX = cursorPoint ? cursorPoint.x : baseRect ? baseRect.left : 16;
  const rawY = cursorPoint ? cursorPoint.y : baseRect ? baseRect.bottom + 4 : 16;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const x = Math.max(8, Math.min(rawX, vw - rect.width - 8));
  const y = Math.max(8, Math.min(rawY, vh - rect.height - 8));
  menu.style.positionAnchor = "none";
  menu.style.left = `${Math.round(x)}px`;
  menu.style.top = `${Math.round(y)}px`;
}

export function ContextMenuRow({
  selected = false,
  onSelect,
  rowAriaLabel,
  menuLabel,
  items = [],
  children,
}) {
  const uid = useId().replace(/:/g, "");
  const menuId = `ctx-menu-${uid}`;
  const btnAnchorName = `--ctx-anchor-${uid}`;
  const cursorAnchorName = `--ctx-cursor-${uid}`;

  const menuRef = useRef(null);
  const focusgroupRef = useRef(null);
  const btnRef = useRef(null);
  const cursorAnchorRef = useRef(null);
  const pointRef = useRef(null);

  const [open, setOpen] = useState(false);

  const hideMenu = useCallback(() => {
    const menu = menuRef.current;
    if (!menu) return;
    if (supportsNativePopover()) {
      try {
        if (menu.matches(":popover-open")) menu.hidePopover();
      } catch {
        // Already closed
      }
    } else if (menu.getAttribute("data-fallback-open") === "true") {
      menu.removeAttribute("data-fallback-open");
      menu.style.left = "";
      menu.style.top = "";
      menu.style.positionAnchor = "";
      pointRef.current = null;
      setOpen(false);
    }
  }, []);

  useEffect(() => {
    const menu = menuRef.current;
    if (!menu) return undefined;

    if (!supportsNativePopover()) {
      const onDocPointerDown = (e) => {
        if (
          menu.getAttribute("data-fallback-open") === "true" &&
          !menu.contains(e.target) &&
          !btnRef.current?.contains(e.target)
        ) {
          hideMenu();
        }
      };
      const onDocKeyDown = (e) => {
        if (e.key === "Escape" && menu.getAttribute("data-fallback-open") === "true") {
          hideMenu();
          btnRef.current?.focus();
        }
      };
      document.addEventListener("pointerdown", onDocPointerDown);
      document.addEventListener("keydown", onDocKeyDown);
      return () => {
        document.removeEventListener("pointerdown", onDocPointerDown);
        document.removeEventListener("keydown", onDocKeyDown);
      };
    }

    const onToggle = (e) => {
      const isOpen = e.newState === "open";
      setOpen(isOpen);
      if (isOpen) {
        const pt = pointRef.current;
        if (pt && cursorAnchorRef.current) {
          cursorAnchorRef.current.style.left = `${pt.x}px`;
          cursorAnchorRef.current.style.top = `${pt.y}px`;
        }
        positionContextMenu(menu, btnRef.current, pt);
        const firstEnabled = focusgroupRef.current?.querySelector(
          'button:not(:disabled), [role="menuitem"]:not([aria-disabled="true"])',
        );
        if (firstEnabled && pt) {
          requestAnimationFrame(() => firstEnabled.focus({ preventScroll: true }));
        }
      } else {
        pointRef.current = null;
        menu.style.left = "";
        menu.style.top = "";
        menu.style.positionAnchor = "";
      }
    };

    menu.addEventListener("toggle", onToggle);
    return () => menu.removeEventListener("toggle", onToggle);
  }, [hideMenu]);

  // Polyfill roving arrow/Home/End focusgroup navigation only when native focusGroup is absent
  useEffect(() => {
    if (supportsNativeFocusGroup()) return undefined;
    const container = focusgroupRef.current;
    if (!container) return undefined;

    container.setAttribute("role", "menu");
    const getItems = () =>
      [...container.querySelectorAll("button:not(:disabled)")].map((el) => {
        el.setAttribute("role", "menuitem");
        return el;
      });
    const list = getItems();
    list.forEach((el, idx) => {
      el.tabIndex = idx === 0 ? 0 : -1;
    });

    const onKeyDown = (e) => {
      const curList = getItems();
      const idx = curList.indexOf(document.activeElement);
      let nextIdx = -1;
      if (e.key === "ArrowDown") nextIdx = idx < 0 ? 0 : (idx + 1) % curList.length;
      else if (e.key === "ArrowUp") nextIdx = idx <= 0 ? curList.length - 1 : idx - 1;
      else if (e.key === "Home") nextIdx = 0;
      else if (e.key === "End") nextIdx = curList.length - 1;
      if (nextIdx >= 0 && curList[nextIdx]) {
        e.preventDefault();
        curList.forEach((el, i) => {
          el.tabIndex = i === nextIdx ? 0 : -1;
        });
        curList[nextIdx].focus();
      }
    };

    container.addEventListener("keydown", onKeyDown);
    return () => container.removeEventListener("keydown", onKeyDown);
  }, [items.length]);

  const openAt = (clientX, clientY) => {
    const menu = menuRef.current;
    if (!menu) return;
    pointRef.current = clientX != null && clientY != null ? { x: clientX, y: clientY } : null;
    if (pointRef.current && cursorAnchorRef.current) {
      cursorAnchorRef.current.style.left = `${pointRef.current.x}px`;
      cursorAnchorRef.current.style.top = `${pointRef.current.y}px`;
    }
    if (!supportsNativePopover()) {
      menu.setAttribute("data-fallback-open", "true");
      setOpen(true);
      requestAnimationFrame(() => {
        positionContextMenu(menu, btnRef.current, pointRef.current);
        const firstEnabled = focusgroupRef.current?.querySelector(
          'button:not(:disabled), [role="menuitem"]:not([aria-disabled="true"])',
        );
        firstEnabled?.focus({ preventScroll: true });
      });
      return;
    }
    try {
      if (menu.matches(":popover-open")) menu.hidePopover();
      menu.showPopover({ source: cursorAnchorRef.current || btnRef.current });
    } catch {
      menu.showPopover?.();
    }
  };

  return (
    <div
      className={`listRow ${selected ? "selected" : ""}`}
      onContextMenu={(e) => {
        e.preventDefault();
        openAt(e.clientX, e.clientY);
      }}
    >
      <button
        type="button"
        className={`listItem ${selected ? "selected" : ""}`}
        onClick={onSelect}
        aria-label={rowAriaLabel}
      >
        {children}
      </button>

      <button
        ref={btnRef}
        type="button"
        className="secondary row-menu-btn"
        popoverTarget={menuId}
        popoverTargetAction="toggle"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Actions for ${menuLabel}`}
        style={{ anchorName: btnAnchorName }}
        onClick={(e) => {
          pointRef.current = null;
          if (!supportsNativePopover()) {
            e.preventDefault();
            if (menuRef.current?.getAttribute("data-fallback-open") === "true") hideMenu();
            else openAt(null, null);
          }
        }}
      >
        <svg
          aria-hidden="true"
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M12 5v.01 M12 12v.01 M12 19v.01" />
        </svg>
      </button>

      <span
        ref={cursorAnchorRef}
        className="menu-anchor"
        aria-hidden="true"
        style={{ anchorName: cursorAnchorName }}
      />

      <div
        id={menuId}
        ref={menuRef}
        popover="auto"
        className="ctx-menu"
        style={{ positionAnchor: btnAnchorName }}
      >
        <div ref={focusgroupRef} focusgroup="menu nomemory" aria-label={menuLabel}>
          {items.map((item) => (
            <React.Fragment key={item.id}>
              {item.dividerBefore && <hr />}
              <button
                type="button"
                className={`ctx-menu-item ${item.danger ? "danger" : ""}`}
                disabled={Boolean(item.disabled)}
                onClick={() => {
                  hideMenu();
                  item.onSelect?.();
                }}
              >
                {item.label}
              </button>
            </React.Fragment>
          ))}
        </div>
      </div>
    </div>
  );
}
