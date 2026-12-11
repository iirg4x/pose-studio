/** iPadOS can report a desktop UA and a fine pointer when a trackpad is attached. */
export function touchLayout(
  coarse: boolean,
  touchPoints: number,
  shortSide: number,
  tabletOS: boolean,
  secondaryTouch: boolean,
) {
  return coarse || (touchPoints > 0 && (tabletOS || (secondaryTouch && shortSide <= 1024)));
}
