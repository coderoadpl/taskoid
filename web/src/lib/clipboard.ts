export const copyText = async (text: string) => {
  if (navigator.clipboard === undefined) return false;
  return navigator.clipboard.writeText(text).then(() => true, () => false);
};

export const taskLink = (ref: string, href: string = window.location.href) => {
  const url = new URL(href);
  url.searchParams.set('task', ref);
  url.searchParams.delete('tab');
  return url.href;
};
