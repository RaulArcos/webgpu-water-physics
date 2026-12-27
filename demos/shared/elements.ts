export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  properties: Partial<HTMLElementTagNameMap[K]> = {},
): HTMLElementTagNameMap[K] {
  return Object.assign(document.createElement(tag), properties);
}

export function field(name: string, ...controls: HTMLElement[]): HTMLElement {
  const label = element('label', { className: 'field' });
  label.append(element('span', { textContent: name }), ...controls);
  return label;
}
