let supportsDisplayTransitionCache: boolean | undefined;

function canTransitionDisplay(): boolean {
  if (supportsDisplayTransitionCache !== undefined) {
    return supportsDisplayTransitionCache;
  }
  if (
    typeof window === 'undefined' ||
    !window.CSS?.supports?.('transition-behavior', 'allow-discrete') ||
    !document.body
  ) {
    return false;
  }
  const probe = document.createElement('div');
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = 'none';
  supportsDisplayTransitionCache = getComputedStyle(probe).display === 'block';
  probe.remove();
  return supportsDisplayTransitionCache;
}

function supportsTopLayerExit(): boolean {
  return typeof window !== 'undefined' && Boolean(window.CSS?.supports?.('overlay', 'auto')) && canTransitionDisplay();
}

const programmaticCloseSet = new WeakSet<HTMLDialogElement>();

export function openModalDialog(dialog: HTMLDialogElement): void {
  programmaticCloseSet.delete(dialog);
  dialog.removeAttribute('data-closing');
  if (!dialog.open) {
    dialog.showModal();
  }
}

export async function closeModalDialog(
  dialog: HTMLDialogElement,
  options: { suppressReturn?: boolean } = {},
): Promise<void> {
  if (!dialog.open) return;
  const suppressReturn = options.suppressReturn ?? true;
  if (suppressReturn) {
    programmaticCloseSet.add(dialog);
  } else {
    programmaticCloseSet.delete(dialog);
  }
  if (!supportsTopLayerExit()) {
    dialog.setAttribute('data-closing', '');
    const animations = dialog.getAnimations({ subtree: true });
    if (animations.length > 0) {
      await Promise.race([
        Promise.allSettled(animations.map((a) => a.finished)),
        new Promise<void>((resolve) => {
          window.setTimeout(resolve, 260);
        }),
      ]);
    }
    if (!dialog.hasAttribute('data-closing')) {
      programmaticCloseSet.delete(dialog);
      return;
    }
    dialog.removeAttribute('data-closing');
  }
  if (dialog.open) {
    dialog.close();
  }
}

/**
 * Wires standard returnValue reading + reset on close, plus top-layer exit animation
 * fallback for browsers lacking overlay/discrete-display transitions.
 * Programmatic closes suppress onReturn by default so they never trigger unintended resume actions.
 */
export function wireModalDialog(
  dialog: HTMLDialogElement,
  options: {
    onReturn?: (value: string) => void;
    onCancel?: (event: Event) => boolean | void;
  } = {},
): void {
  dialog.addEventListener('cancel', (event) => {
    const keepOpen = options.onCancel?.(event);
    if (keepOpen) {
      event.preventDefault();
      return;
    }
    event.preventDefault();
    void closeModalDialog(dialog, { suppressReturn: false });
  });

  dialog.addEventListener('close', () => {
    dialog.removeAttribute('data-closing');
    const wasProgrammatic = programmaticCloseSet.delete(dialog);
    const val = dialog.returnValue;
    dialog.returnValue = '';
    if (wasProgrammatic && val === '') {
      return;
    }
    options.onReturn?.(val);
  });
}

export function bindImeSafeEnter(input: HTMLInputElement, onSubmit: () => void): void {
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    if (event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    onSubmit();
  });
}
