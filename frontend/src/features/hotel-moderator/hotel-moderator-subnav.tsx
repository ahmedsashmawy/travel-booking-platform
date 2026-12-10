'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { BedIcon, BuildingsIcon, CalendarDotsIcon, ReceiptIcon } from '@phosphor-icons/react';
import { cn } from '@/lib/utils';

const LINKS = [
  {
    href: '/moderator/hotel',
    label: 'Profile & policies',
    icon: BuildingsIcon,
    exact: true,
  },
  { href: '/moderator/hotel/rooms', label: 'Rooms', icon: BedIcon },
  {
    href: '/moderator/hotel/availability',
    label: 'Availability grid',
    icon: CalendarDotsIcon,
  },
  {
    href: '/moderator/hotel/reservations',
    label: 'Reservations',
    icon: ReceiptIcon,
  },
];

/** GEN-14: one row of workspace tabs, scrollable on phones, current page marked. */
export function HotelModeratorSubnav() {
  const pathname = usePathname();

  return (
    <nav aria-label="Hotel workspace" className="-mx-4 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0">
      <ul className="flex min-w-max items-center gap-1.5 sm:min-w-0 sm:flex-wrap">
        {LINKS.map(({ href, label, icon: Icon, exact }) => {
          const active = exact ? pathname === href : pathname?.startsWith(href);
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-lg border px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                  active
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border bg-card text-muted-foreground hover:bg-surface-subtle hover:text-foreground',
                )}
              >
                <Icon aria-hidden="true" weight={active ? 'fill' : 'regular'} className="size-4 shrink-0" />
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
