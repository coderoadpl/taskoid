export const copyText = (text: string) => {
  void navigator.clipboard?.writeText(text).catch(() => undefined);
};

export const taskLink = (ref: string, href: string = window.location.href) => {
  const url = new URL(href);
  url.searchParams.set('task', ref);
  url.searchParams.delete('tab');
  return url.href;
};
