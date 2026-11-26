export type Screen = 'loading' | 'signin' | 'owner' | 'denied' | 'error' | 'setup' | 'unverified';
export function createCabinetClient(
  address: URL,
  replace: (path: string) => void,
  navigate: (url: string) => void,
  fetcher = fetch,
) {
  let initial: Promise<Screen> | undefined;
  const params = new URLSearchParams(address.search);
  const callback = address.pathname === '/auth/return';
  if (callback) replace('/');

  function post(path: string, body?: object) {
    const options: RequestInit = { method: 'POST', cache: 'no-store', credentials: 'same-origin' };
    if (body) {
      options.headers = { 'Content-Type': 'application/json' };
      options.body = JSON.stringify(body);
    }
    return fetcher(path, options);
  }
  async function access(response: Response): Promise<Screen> {
    if (response.status === 200 && (await response.json()).role === 'owner') return 'owner';
    if (response.status === 401) return 'signin';
    if (response.status === 403) return 'denied';
    const result = await response.json().catch(() => ({}));
    if (result.error === 'vk_id_not_configured') return 'setup';
    if (result.error === 'profile_unverified') return 'unverified';
    return 'error';
  }
  async function read(): Promise<Screen> {
    return access(await fetcher('/api/owner', { cache: 'no-store', credentials: 'same-origin' }));
  }
  async function initialize(): Promise<Screen> {
    if (!callback) return read();
    if (params.has('error')) return 'signin';
    const result = await post('/api/auth/vk-id/finish', Object.fromEntries(params));
    return access(result);
  }
  return {
    load() {
      return (initial ??= initialize().catch(() => 'error' as const));
    },
    read,
    async signIn(): Promise<Screen> {
      const response = await post('/api/auth/vk-id/start');
      if (!response.ok) return access(response);
      const result = await response.json();
      if (typeof result.url !== 'string' || new URL(result.url).origin !== 'https://id.vk.ru')
        return 'error';
      navigate(result.url);
      return 'loading';
    },
    async logout(): Promise<Screen> {
      const result = await post('/api/logout');
      if (result.status !== 204) throw new Error('logout_failed');
      return 'signin';
    },
  };
}
export type CabinetClient = ReturnType<typeof createCabinetClient>;
