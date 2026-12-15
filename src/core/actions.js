export const CHECKOUT_URL_PREFIX = 'https://buy.stripe.com/';

async function requestNavigation(message) {
  const response = await chrome.runtime.sendMessage(message);
  if (response?.error) throw new Error(response.error);
}

export function openOptions(hash) {
  return requestNavigation({ type: 'unfold:open-options', hash });
}

export function openCheckout(url) {
  return requestNavigation({ type: 'unfold:open-url', url });
}
