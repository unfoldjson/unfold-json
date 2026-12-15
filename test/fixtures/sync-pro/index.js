export function installPro(registry) {
  registry.register('hugeFile', (container, { text }) => {
    const marker = container.ownerDocument.createElement('p');
    marker.id = 'fake-callable-huge-file';
    marker.textContent = String(text.length);
    container.append(marker);
    return { destroy: () => marker.remove() };
  });
}

export function mountProSettings() {}
