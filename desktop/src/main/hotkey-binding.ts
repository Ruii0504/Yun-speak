/** 已校验的物理按键组合；键盘与鼠标编号使用独立命名空间。 */
export interface HotkeyBinding {
  keys: number[];
  buttons: number[];
}

/** 未知、空项或重复组件直接拒绝，绝不降级为另一快捷键。 */
export function parseHotkeyBinding(
  value: string,
  keyNames: Readonly<Record<string, number>>,
  mouseNames: Readonly<Record<string, number>>,
): HotkeyBinding | null {
  const binding: HotkeyBinding = { keys: [], buttons: [] };
  for (const part of value.split("+")) {
    const name = part.trim();
    const key = keyNames[name];
    const button = mouseNames[name];
    if (name && typeof key === "number") {
      if (binding.keys.includes(key)) return null;
      binding.keys.push(key);
    } else if (name && typeof button === "number") {
      if (binding.buttons.includes(button)) return null;
      binding.buttons.push(button);
    } else {
      return null;
    }
  }
  return binding;
}

export function matchesHotkeyBinding(
  binding: HotkeyBinding | null,
  pressedKeys: ReadonlySet<number>,
  pressedButtons: ReadonlySet<number>,
): boolean {
  return binding !== null &&
    binding.keys.every((key) => pressedKeys.has(key)) &&
    binding.buttons.every((button) => pressedButtons.has(button));
}

export function sameHotkeyBinding(a: HotkeyBinding | null, b: HotkeyBinding | null): boolean {
  return a !== null && b !== null &&
    a.keys.length === b.keys.length && a.buttons.length === b.buttons.length &&
    a.keys.every((key) => b.keys.includes(key)) &&
    a.buttons.every((button) => b.buttons.includes(button));
}
