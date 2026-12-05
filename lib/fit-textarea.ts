/**
 * Grows a chat input with its text. Collapsing to "auto" re-lays out the whole conversation,
 * so only do that when the text got shorter and the box may need to shrink.
 */
export function fitTextarea(element: HTMLTextAreaElement, maxHeight: number): void {
    const length = element.value.length;
    const previous = Number(element.dataset.fitLength || 0);
    element.dataset.fitLength = String(length);
    if (length < previous || !element.style.height) element.style.height = "auto";
    const wanted = `${Math.min(element.scrollHeight, maxHeight)}px`;
    if (element.style.height !== wanted) element.style.height = wanted;
}
