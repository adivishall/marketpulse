/** Tiny DOM builder. All text is inserted with textContent semantics (no innerHTML), so API data can't inject markup. */
export type Child = Node | string | number | null | undefined | false | Child[];
type Handler = (ev: Event) => void;
export type Props = { [key: string]: string | number | boolean | null | undefined | Handler | Record<string, string> };

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props | null, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k === "class") e.className = String(v);
    else if (k.startsWith("on") && typeof v === "function") e.addEventListener(k.slice(2), v as Handler);
    else if (k === "dataset" && typeof v === "object") Object.assign(e.dataset, v);
    else if (k === "style") e.style.cssText = String(v);
    else if (k === "value" || k === "checked") (e as unknown as Record<string, unknown>)[k] = v;
    else e.setAttribute(k, v === true ? "" : String(v));
  }
  append(e, kids);
  return e;
}

function append(parent: Node, kids: Child[]) {
  for (const c of kids) {
    if (c == null || c === false) continue;
    if (Array.isArray(c)) append(parent, c);
    else parent.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

/** Replace an element's children, skipping empty values. */
export function mount(el: Element, ...kids: Child[]): void {
  el.replaceChildren();
  append(el, kids);
}

export function $<T extends Element = HTMLElement>(sel: string, root: ParentNode = document): T {
  const el = root.querySelector<T>(sel);
  if (!el) throw new Error(`Missing element ${sel}`);
  return el;
}
