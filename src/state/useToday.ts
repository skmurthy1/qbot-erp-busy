import { useEffect, useState } from 'react';
import { todayLocal } from '@/lib/date';

export function useToday(): string {
  const [today, setToday] = useState(todayLocal);

  useEffect(() => {
    const timer = window.setInterval(() => setToday(todayLocal()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  return today;
}
