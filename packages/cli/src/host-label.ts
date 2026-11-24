export const hostHeaders = (hostname: string): Record<string, string> => {
  const label = hostname.replace(/[^\x21-\x7e]/g, '').slice(0, 255);
  return label.length === 0 ? {} : { 'Taskoid-Host': label };
};
