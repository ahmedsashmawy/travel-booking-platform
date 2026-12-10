'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { WarningCircleIcon } from '@phosphor-icons/react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';

export interface HotelWorkspaceErrorProps {
  error: Error & { digest?: string };
  reset: () => void;
  heading: string;
  description: string;
}

/** GEN-16 recovery boundary shared by the hotel workspace routes: retry or go back to the overview. */
export function HotelWorkspaceError({ error, reset, heading, description }: HotelWorkspaceErrorProps) {
  useEffect(() => {
    console.error(`${heading}:`, error);
  }, [error, heading]);

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-5 px-4 py-16">
      <h1 className="font-display text-2xl font-semibold text-foreground">{heading}</h1>
      <Alert variant="destructive">
        <WarningCircleIcon aria-hidden="true" />
        <AlertTitle>Nothing was changed</AlertTitle>
        <AlertDescription>{description}</AlertDescription>
      </Alert>
      <div className="flex flex-wrap gap-3">
        <Button type="button" onClick={reset}>
          Try again
        </Button>
        <Button asChild variant="outline">
          <Link href="/moderator/hotel">Hotel overview</Link>
        </Button>
      </div>
    </div>
  );
}
