export const initialLayout = {
  nav: "top",
  chat: "left",
  width: 340,
  height: 290,
  navWidth: 214,
  navHeight: 68,
};
export function connectLayout(host, initial = initialLayout) {
  let layout = { ...initial },
    drag = null;
  function render() {
    host.dataset.nav = layout.nav;
    host.dataset.chat = layout.chat;
    for (const [key, css] of Object.entries({
      width: "--chat-w",
      height: "--chat-h",
      navWidth: "--nav-w",
      navHeight: "--nav-h",
    }))
      host.style.setProperty(css, layout[key] + "px");
    for (const [selector, vertical, key] of [
      [".chat-divider", layout.chat !== "bottom", layout.chat === "bottom" ? "height" : "width"],
      [".nav-divider", layout.nav === "side", layout.nav === "side" ? "navWidth" : "navHeight"],
    ]) {
      const divider = host.querySelector(selector);
      if (!divider) continue;
      divider.setAttribute("aria-orientation", vertical ? "vertical" : "horizontal");
      divider.setAttribute("aria-valuenow", String(layout[key]));
    }
  }
  function axes(divider) {
    if (divider.matches(".chat-divider"))
      return layout.chat === "bottom"
        ? ["height", "clientY", -1]
        : ["width", "clientX", layout.chat === "left" ? 1 : -1];
    return layout.nav === "top" ? ["navHeight", "clientY", 1] : ["navWidth", "clientX", 1];
  }
  function resize(key, size) {
    const space = host.getBoundingClientRect();
    const [min, max] = {
      width: [210, space.width - 270],
      height: [150, space.height - 190],
      navWidth: [135, space.width - 510],
      navHeight: [44, space.height / 3],
    }[key];
    layout[key] = Math.round(Math.max(min, Math.min(max, size)));
    render();
  }
  const divider = (e) => e.target.closest(".chat-divider,.nav-divider");
  host.addEventListener("pointerdown", (e) => {
    const d = divider(e);
    if (!d) return;
    const [key, axis, sign] = axes(d);
    drag = { key, axis, sign, pos: e[axis], start: layout[key] };
    d.setPointerCapture(e.pointerId);
    d.focus();
    e.preventDefault();
  });
  host.addEventListener("pointermove", (e) => {
    if (drag) resize(drag.key, drag.start + drag.sign * (e[drag.axis] - drag.pos));
  });
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"])
    host.addEventListener(name, () => (drag = null));
  host.addEventListener("keydown", (e) => {
    const d = divider(e);
    if (!d) return;
    const [key, axis, sign] = axes(d);
    const change = axis === "clientX" ? { ArrowLeft: -1, ArrowRight: 1 } : { ArrowUp: -1, ArrowDown: 1 };
    if (e.key in change) {
      e.preventDefault();
      resize(key, layout[key] + change[e.key] * sign * (e.shiftKey ? 48 : 12));
    }
  });
  render();
  return {
    get: () => ({ ...layout }),
    set(next) {
      layout = { ...layout, ...next };
      render();
    },
  };
}
