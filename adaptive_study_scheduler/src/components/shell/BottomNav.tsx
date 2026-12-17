import React from 'react';
import type { NavigationTab } from '../../types';
import { NAV_ITEMS } from './navItems';

/* The phone navigation: tabs where the thumb already is. Hidden from lg up, where the header carries them. */
export const BottomNav: React.FC<{
  tab: NavigationTab;
  onTab: (t: NavigationTab) => void;
  counts?: Partial<Record<NavigationTab, number>>;
}> = ({ tab, onTab, counts }) => (
  <nav
    aria-label="Main"
    className="fixed inset-x-0 bottom-0 z-40 border-t border-rule bg-ground/95 backdrop-blur-md lg:hidden"
    style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
  >
    <div className="grid grid-cols-4">
      {NAV_ITEMS.map((n) => {
        const on = tab === n.tab;
        const count = counts?.[n.tab];
        return (
          <button
            key={n.tab}
            id={`bottom-${n.navId}`}
            type="button"
            onClick={() => onTab(n.tab)}
            aria-current={on ? 'page' : undefined}
            className={`relative flex flex-col items-center gap-1 pb-2 pt-2.5 text-micro font-medium cursor-pointer ${on ? 'text-ink' : 'text-muted'}`}
          >
            <span className={`flex h-7 w-12 items-center justify-center rounded-full ${on ? 'bg-sunk' : ''}`}><n.icon className="h-5 w-5" strokeWidth={on ? 2.25 : 1.75} /></span>
            {n.label}
            {!!count && (
              <span className="absolute left-1/2 top-1.5 ml-3 min-w-4 rounded-full bg-ink px-1 text-center text-micro font-semibold leading-4 text-on-ink tabular">{count}</span>
            )}
          </button>
        );
      })}
    </div>
  </nav>
);
