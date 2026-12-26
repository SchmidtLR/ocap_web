import { ApiError } from "../../data/apiClient";
import type { I18n } from "../../i18n/i18n";
import { directorTranslations } from "../../i18n/director";

/** The text for a failed Director request. The server names its errors by a code. */
export function directorError(error: unknown, t: I18n["t"]): string {
  if (error instanceof ApiError) {
    const key = `director_error_${error.detail}`;
    return key in directorTranslations ? t(key) : t("director_error_other", { status: error.status });
  }
  return t("director_error_offline");
}
