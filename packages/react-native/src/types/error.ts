// The SDK's error types. SDK Core's error codes map onto them (`src/sdk-core/commands.ts`).
export interface ApiErrorResponse {
  code:
    | "not_found"
    | "gone"
    | "bad_request"
    | "internal_server_error"
    | "unauthorized"
    | "method_not_allowed"
    | "not_authenticated"
    | "forbidden"
    | "network_error"
    | "too_many_requests";
  message: string;
  status: number;
  url?: URL;
  details?: Record<
    string,
    string | string[] | number | number[] | boolean | boolean[]
  >;
  responseMessage?: string;
}

export interface MissingFieldError {
  code: "missing_field";
  field: string;
}

export interface NotSetupError {
  code: "not_setup";
  message: string;
}

export interface InvalidCodeError {
  code: "invalid_code";
  message: string;
}
