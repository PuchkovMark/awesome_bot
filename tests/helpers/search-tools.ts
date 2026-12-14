import { webTools } from '../../src/tools/web-search';
import { createToolRegistry } from '../../src/tools/registry';
import { authorizationFixture } from './authorization-fixture';
import { scopeForService } from './connection-scope';
import { FakeAdapter } from './fake-adapters';

export async function searchTools(options: Parameters<typeof webTools>[0]) {
  const f = await authorizationFixture();
  const web = webTools(options);
  const registry = createToolRegistry(
    web.tools,
    {
      platform: 'test-a',
      adapter: new FakeAdapter('test-a'),
      chatId: 'test-a:one',
      userId: 'test-a:user',
      authorization: f.service.context({
        scope: scopeForService(f.service, 'test-a:one'),
        userId: 'test-a:user',
      }),
      isAdmin: false,
    },
    options.current,
  );
  const issued = await registry.schemas(true);
  return {
    ...web,
    issued,
    close: f.close,
    call: async (name: string, args: object) =>
      JSON.parse(
        (
          await registry.execute(
            { id: 'search', name, arguments: JSON.stringify(args) },
            issued,
            true,
          )
        ).text,
      ),
  };
}
