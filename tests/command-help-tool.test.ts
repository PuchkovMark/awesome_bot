import { expect, test } from 'vitest';
import { commandHelpTool } from '../src/app/command-help-tool';
import type { ToolContext } from '../src/contracts/index';
import { commandHelp } from '../src/app/command-help';

test('код справки возвращает владельцу точную команду, участнику оставляет его список', async () => {
  let owner = true;
  const tool = commandHelpTool({
    actor: 'vk:1',
    async read() {
      const granted = owner;
      return {
        role: owner ? 'owner' : 'member',
        enabled: true,
        mode: 'normal',
        current: () => owner === granted,
      };
    },
  });
  const context = {} as ToolContext;
  const call = { id: 'help', name: 'command_help', arguments: '{}' };
  const result = await tool.execute({ topic: 'расход' }, context, call);
  const { entries } = JSON.parse(result.text);
  expect(entries[0]).toMatchObject({ syntax: '/Показать расход' });
  expect(commandHelp('owner', undefined, true, 'normal', 'vk:1', '/помощь расход')).toBe(
    entries[0].syntax + ' — ' + entries[0].usage,
  );
  owner = false;
  expect(result.current?.()).toBe(false);
  expect((await tool.execute({ topic: 'расход' }, context, call)).text).not.toMatch(
    /показать расход/iu,
  );
});
