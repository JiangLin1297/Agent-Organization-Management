import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './icons.js';
import { t } from './i18n.js';

export interface MenuAnchor {
  trigger: HTMLButtonElement;
  x: number;
  y: number;
}

export interface MemberMenuAnchor extends MenuAnchor { member: string }

export function ContextMenu({ anchor, dismiss, label, children }: {
  anchor: MenuAnchor; dismiss: () => void; label: string; children: ReactNode;
}) {
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const popup = menu.current;
    if (!popup) return;
    const gap = 8;
    popup.style.left = Math.max(gap, Math.min(anchor.x, innerWidth - popup.offsetWidth - gap)) + 'px';
    popup.style.top = Math.max(gap, Math.min(anchor.y, innerHeight - popup.offsetHeight - gap)) + 'px';
    popup.querySelector('button')?.focus();
  }, [anchor]);

  useEffect(() => {
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !menu.current?.contains(event.target) && !anchor.trigger.contains(event.target)) {
        dismiss();
      }
    }
    window.addEventListener('pointerdown', outside);
    window.addEventListener('resize', dismiss);
    return () => {
      window.removeEventListener('pointerdown', outside);
      window.removeEventListener('resize', dismiss);
    };
  }, [anchor, dismiss]);

  return createPortal(<div className="member-menu" ref={menu} role="menu" aria-label={label}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) dismiss(); }}
    onKeyDown={event => {
      if (event.key === 'Escape' || event.key === 'Tab') {
        if (event.key === 'Escape') event.preventDefault();
        dismiss();
        anchor.trigger.focus();
        return;
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    }}>
    {children}
  </div>, document.body);
}

export function MemberMenu({ anchor, dismiss, chat, rename, edit }: {
  anchor: MemberMenuAnchor; dismiss: () => void; chat: () => void; rename: () => void; edit: () => void;
}) {
  return <ContextMenu anchor={anchor} dismiss={dismiss} label={t('Member actions')}>
    <button type="button" role="menuitem" tabIndex={-1} onClick={chat}><Icon name="chat" size={16}/>{t('Chat with member')}</button>
    <button type="button" role="menuitem" tabIndex={-1} onClick={rename}><Icon name="edit" size={16}/>{t('Rename member')}</button>
    <button type="button" role="menuitem" tabIndex={-1} onClick={edit}><Icon name="settings" size={16}/>{t('Edit member')}</button>
  </ContextMenu>;
}
