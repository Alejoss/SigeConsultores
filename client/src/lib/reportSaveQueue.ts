export class ReportSaveQueue {
  private tail: Promise<boolean> = Promise.resolve(true);
  pending = 0;
  enqueue(task: () => Promise<void>): Promise<boolean> {
    this.pending++;
    const next = this.tail.then(async () => {
      try {
        await task();
        return true;
      } catch {
        return false;
      } finally {
        this.pending--;
      }
    });
    this.tail = next;
    return next;
  }
  wait(): Promise<boolean> {
    return this.tail;
  }
}
export function reportFileBase64(file: File): Promise<string> {
  if (!file.size || file.size > 8 * 1024 * 1024)
    return Promise.reject(
      new Error("El archivo debe tener contenido y no superar 8 MB.")
    );
  if (
    !["image/jpeg", "image/png", "image/webp", "application/pdf"].includes(
      file.type
    )
  )
    return Promise.reject(
      new Error("Selecciona una foto JPG, PNG, WebP o un PDF.")
    );
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("No se pudo leer el archivo."));
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
    reader.readAsDataURL(file);
  });
}
