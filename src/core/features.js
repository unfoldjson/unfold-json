export function createRegistry() {
  const features = new Map();
  return {
    register: (name, impl) => { features.set(name, impl); },
    get: name => features.get(name),
    has: name => features.has(name),
    list: () => [...features.keys()],
  };
}
