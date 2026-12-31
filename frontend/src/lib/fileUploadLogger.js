import api from "@/api";

/**
 * اعتبارسنجی فایل بر اساس ویژگی‌های امنیتی افتا و ثبت لاگ ممیزی
 * @param {Object} options
 * @param {File} options.file - فایل انتخاب‌شده
 * @param {string} [options.operation="ADD"] - نوع عملیات: "ADD" | "DELETE" | "IMPORT" | "DOWNLOAD"
 * @param {string} [options.dataType="1"] - نوع داده: 1 ضمیمه/سند، 2 ایمپورت داده کاربری، 3 اطلاعات مالی
 * @param {string} [options.attachmentId] - شناسه کلید ضمیمه (جهت لاگ حذف)
 * @param {string} [options.docId] - شناسه سند مرتبط
 * @param {string[]} [options.allowedExtensions] - پسوندهای مجاز؛ پیش‌فرض اسناد و تصاویر
 * @param {number} [options.maxSizeMb=10] - حداکثر حجم مجاز فایل به مگابایت
 * @param {string} [options.label="فایل"] - نام فارسی نوع فایل برای پیام خطا
 */
export async function validateAndLogFileUpload({
  file,
  operation = "ADD",
  dataType = "1",
  attachmentId,
  docId,
  taskId,
  taskRotationId,
  allowedExtensions: customAllowed,
  maxSizeMb = 10,
  label = "فایل"
}) {
  const allowedExtensions = customAllowed && customAllowed.length
    ? customAllowed
    : [".pdf", ".doc", ".docx", ".jpg", ".jpeg", ".png"];
  const fileName = file?.name || "file.xlsx";
  const fileSize = file?.size || 102400;
  const ext = fileName.includes(".") ? fileName.substring(fileName.lastIndexOf(".")).toLowerCase() : "";

  const allowedStr = allowedExtensions.map(e => e.replace(".", "")).join(", ");

  const logRejection = async (customMessage) => {
    try {
      await api.post("/api/security/validate-user-data", {
        type: "FILE_CORRUPTED_ERROR",
        operation,
        originalFileName: fileName,
        fileSizeBytes: fileSize,
        docType: ext.replace(".", "").toUpperCase() || "UNKNOWN",
        dataType,
        allowedFormat: allowedStr,
        customMessage
      });
    } catch (e) {}
  };

  // ۱ & ۳. بررسی پسوند و فرمت فایل
  if (!allowedExtensions.includes(ext)) {
    await logRejection(`Message : کاربر قصد بارگذاری فایلی با فرمت ${ext || "نامشخص"} را داشته، در صورتی که فرمت‌های مجاز ${allowedStr} می‌باشند.`);
    throw new Error(`فرمت ${label} انتخاب شده (${ext || "نامشخص"}) غیرمجاز می‌باشد. پسوندهای مجاز: ${allowedStr}`);
  }

  // ۲. بررسی حجم فایل
  if (fileSize > maxSizeMb * 1024 * 1024) {
    await logRejection(`Message : کاربر قصد بارگذاری فایلی با حجم ${(fileSize / (1024 * 1024)).toFixed(1)}MB را داشته، در صورتی که حداکثر حجم مجاز ${maxSizeMb} مگابایت می‌باشد.`);
    throw new Error(`حجم ${label} انتخاب شده (${(fileSize / (1024 * 1024)).toFixed(1)}MB) از سقف مجاز ${maxSizeMb} مگابایت بیشتر است.`);
  }

  // ۴. ارسال به بک‌اند جهت اعتبارسنجی نهایی و ثبت لاگ ممیزی واقعی افتا
  const payload = {
    type: "ATTACHMENT_SUCCESS",
    operation,
    originalFileName: fileName,
    fileSizeBytes: fileSize,
    docType: ext.replace(".", "").toUpperCase() || "8",
    docCount: "1",
    dataType,
    allowedFormat: allowedStr
  };
  // شناسه‌های واقعی در صورت وجود ارسال می‌شوند؛ در غیر این صورت حذف می‌گردند
  if (attachmentId) payload.attachmentId = attachmentId;
  if (docId) payload.docId = docId;
  if (taskId) payload.taskId = taskId;
  if (taskRotationId) payload.taskRotationId = taskRotationId;

  const res = await api.post("/api/security/validate-user-data", payload);

  return res.data;
}
