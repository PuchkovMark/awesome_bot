import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {ListToolsRequestSchema,CallToolRequestSchema} from '@modelcontextprotocol/sdk/types.js';
const server=new Server({name:'utc-clock',version:'1.0.0'},{capabilities:{tools:{}}});
server.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[{name:'utc_now',description:'Прочитать текущее время UTC.',inputSchema:{type:'object',properties:{},additionalProperties:false}}]}));
server.setRequestHandler(CallToolRequestSchema,async({params})=>{
  if(params.name!=='utc_now'||Object.keys(params.arguments??{}).length)throw Error('invalid_request');
  return {content:[{type:'text',text:new Date().toISOString()}]};
});
await server.connect(new StdioServerTransport());
