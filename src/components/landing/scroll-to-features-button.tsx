'use client';

import { Button } from '@/components/ui/button';

export function ScrollToFeaturesButton() {
  return (
    <Button 
      size="lg" 
      variant="outline" 
      className="h-12 px-8 text-base"
      onClick={() => {
        document.getElementById('features')?.scrollIntoView({ behavior: 'smooth' });
      }}
    >
      Ver características
    </Button>
  );
}