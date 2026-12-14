pub use keystave_core::mcp::{
    dispatch_tool_call, dispatch_tool_call_with_channel, handle_rpc_request,
    handle_rpc_request_with_channel, handle_rpc_value, mcp_tool_definitions, run_mcp_stdio,
    run_mcp_stdio_optional, JsonRpcError, JsonRpcRequest, JsonRpcResponse,
};
pub use keystave_core::mcp_prompts::{mcp_prompt_definitions, render_mcp_prompt};
