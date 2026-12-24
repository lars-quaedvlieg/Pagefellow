import {
  File,
  FileArchive,
  FileCode,
  FileHeadphone,
  FileImage,
  FileSpreadsheet,
  FileText,
  FilePlay,
  Presentation,
  type LucideIcon,
} from "lucide-react";

/** What a file is, by the extension it came with: its icon and a word for it, for a card. */

const KINDS: [RegExp, LucideIcon, string][] = [
  [/^pdf$/, FileText, "PDF"],
  [/^docx?$|^odt$|^rtf$|^pages$|^txt$|^md$/, FileText, "Document"],
  [/^xlsx?$|^ods$|^numbers$|^csv$|^tsv$/, FileSpreadsheet, "Spreadsheet"],
  [/^pptx?$|^odp$|^key$/, Presentation, "Presentation"],
  [/^zip$|^tar$|^gz$|^tgz$|^bz2$|^xz$|^7z$|^rar$|^zst$/, FileArchive, "Archive"],
  [/^heic$|^heif$|^tiff?$|^psd$|^raw$|^cr2$|^nef$|^dng$|^bmp$|^ico$/, FileImage, "Image"],
  [/^mp4$|^mov$|^webm$/, FilePlay, "Video"],
  [/^m4a$|^mp3$|^wav$|^ogg$|^flac$/, FileHeadphone, "Sound"],
  [/^html$|^json$|^py$|^[jt]sx?$|^css$|^ya?ml$|^toml$|^sh$|^tex$/, FileCode, "Code"],
];

export const extensionOf = (name: string) => /\.([a-z0-9]+)(?:[?#]|$)/i.exec(name)?.[1].toLowerCase() ?? "";

export function kindOf(extension: string): { Icon: LucideIcon; kind: string } {
  const [, Icon, kind] = KINDS.find(([pattern]) => pattern.test(extension)) ?? [null, File, "File"];
  return { Icon, kind };
}
