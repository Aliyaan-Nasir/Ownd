export type BuildErrorCode =
  | "invalid_slug"
  | "invalid_build_id"
  | "invalid_zip"
  | "too_many_entries"
  | "too_large"
  | "zip_bomb"
  | "absolute_path"
  | "path_traversal"
  | "invalid_path"
  | "symlink"
  | "special_file"
  | "encrypted"
  | "unsupported_compression"
  | "duplicate_path"
  | "reserved_path"
  | "no_index"
  | "unsupported_html_encoding"
  | "precompressed_html"
  | "invalid_compressed_file"
  | "build_not_found";

/** A build was rejected; `message` is written for the developer who uploaded it. */
export class BuildError extends Error {
  override readonly name = "BuildError";
  constructor(
    readonly code: BuildErrorCode,
    message: string,
  ) {
    super(message);
  }
}
