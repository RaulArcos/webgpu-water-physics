/** Makes a row of buttons act as one choice, and reports the button that was picked. */
export function onChoice(
  buttons: Iterable<HTMLElement>,
  onPick: (button: HTMLElement) => void,
): void {
  const all = [...buttons];
  for (const button of all) {
    button.addEventListener('click', () => {
      for (const other of all) other.ariaPressed = String(other === button);
      onPick(button);
    });
  }
}
