// Which disks are built into this computer. Asked of Windows rather than by looking at D:, E: ...: looking at a network
// drive that is not there takes many seconds.
import koffi from 'koffi';

const k32 = koffi.load('kernel32.dll');
const GetLogicalDrives = k32.func('uint32 __stdcall GetLogicalDrives()');
const GetDriveTypeW = k32.func('uint32 __stdcall GetDriveTypeW(str16 root)');
const DRIVE_FIXED = 3;

/** ["C:\\", "D:\\"] */
export function fixedDisks(): string[] {
  const bits = GetLogicalDrives() as number;
  return Array.from({ length: 26 }, (_, i) => `${String.fromCharCode(65 + i)}:\\`).filter((root, i) => bits & (1 << i) && GetDriveTypeW(root) === DRIVE_FIXED);
}
