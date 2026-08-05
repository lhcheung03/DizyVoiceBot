export type JsonRpcId = number | string | null;

export interface JsonRpcRequest<TParams = Record<string, unknown>> {
  jsonrpc: "2.0";
  id: Exclude<JsonRpcId, null>;
  method: string;
  params?: TParams;
}

export interface JsonRpcSuccess<TResult = unknown> {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result: TResult;
}

export interface JsonRpcFailure {
  jsonrpc: "2.0";
  id: JsonRpcId;
  error: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export type JsonRpcResponse<TResult = unknown> =
  | JsonRpcSuccess<TResult>
  | JsonRpcFailure;

export interface ChatParams {
  message: string;
  provider?: string;
  model?: string;
}

export interface HermesWorkerHealth {
  status: "ready" | "starting" | "crashed" | "fallback";
  pid: number | null;
  startedAt: number | null;
  readyAt: number | null;
}
