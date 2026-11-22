/** Desktop sidebar resizing; the mobile drawer keeps its existing layout. */

/**
 * Mount a pointer- and keyboard-operable resize separator. Retains DOM references
 * for the persistent shell's lifetime; does not mutate application state.
 * @param {HTMLElement} shell Persistent shell.
 * @param {HTMLElement} sidebar Navigation sidebar.
 * @returns {void}
 */
export function mountSidebarResize(shell, sidebar) {
  const handle = document.createElement("div");
  handle.className = "sidebar-resize";
  handle.tabIndex = 0;
  handle.setAttribute("role", "separator");
  handle.setAttribute("aria-label", "Resize sidebar");
  handle.setAttribute("aria-orientation", "vertical");
  handle.title = "Drag to resize sidebar, or use Left and Right arrow keys";
  sidebar.append(handle);
  let width = 0;
  let minimum = 0;
  let maximum = 0;
  let drag = null;

  function apply(value) {
    width = Math.max(minimum, Math.min(maximum, value));
    shell.style.setProperty("--sidebar-width", `${width}px`);
    handle.setAttribute("aria-valuemin", String(Math.round(minimum)));
    handle.setAttribute("aria-valuemax", String(Math.round(maximum)));
    handle.setAttribute("aria-valuenow", String(Math.round(width)));
    handle.setAttribute("aria-valuetext", `${Math.round(width)} pixels`);
  }

  function measure() {
    if (!window.matchMedia("(min-width: 64rem)").matches || !shell.classList.contains("sidebar-open")) return;
    // Measure the original layout, not the shifted composer after expansion.
    shell.classList.add("sidebar-measuring");
    shell.style.removeProperty("--sidebar-width");
    minimum = sidebar.getBoundingClientRect().width;
    const composer = shell.querySelector(".composer");
    maximum = Math.max(minimum, (composer?.getBoundingClientRect().left ?? minimum) - shell.getBoundingClientRect().left - 16);
    apply(width || minimum);
    shell.classList.remove("sidebar-measuring");
  }

  function finish(event) {
    if (!drag || event.pointerId !== drag.id) return;
    drag = null;
    shell.classList.remove("sidebar-resizing");
    if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
  }

  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !event.isPrimary) return;
    measure();
    drag = { id: event.pointerId, x: event.clientX, width };
    handle.setPointerCapture(event.pointerId);
    shell.classList.add("sidebar-resizing");
    handle.focus();
    event.preventDefault();
  });
  handle.addEventListener("pointermove", (event) => {
    if (drag?.id === event.pointerId) apply(drag.width + event.clientX - drag.x);
  });
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) handle.addEventListener(name, finish);
  handle.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    measure();
    const step = event.shiftKey ? 40 : 10;
    apply(event.key === "Home" ? minimum : event.key === "End" ? maximum : width + (event.key === "ArrowRight" ? step : -step));
  });
  // Observe reopening as well as viewport changes without rebuilding the shell.
  const observer = new ResizeObserver(measure);
  observer.observe(shell);
  const visibility = new MutationObserver(() => {
    const open = shell.classList.contains("sidebar-open");
    if (open && handle.getAttribute("aria-hidden") !== "false") {
      handle.setAttribute("aria-hidden", "false");
      measure();
    } else if (!open) handle.setAttribute("aria-hidden", "true");
  });
  visibility.observe(shell, { attributes: true, attributeFilter: ["class"] });
  measure();
}
