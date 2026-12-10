param([string]$Exe = '', [string]$Shortcut = '')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$desktop = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$brand = Join-Path $desktop 'build\brand'
if (!$Exe) { $Exe = Join-Path $brand (Get-Content -LiteralPath (Join-Path $brand 'current-exe.txt') -Raw).Trim() }
if (!$Shortcut) { $Shortcut = Join-Path $brand '轻说.lnk' }
if (!(Test-Path -LiteralPath $Exe)) { throw "Brand exe missing: $Exe" }
$evidence = Join-Path $desktop 'build\brand-verification'
New-Item -ItemType Directory -Path $evidence -Force | Out-Null
Add-Type -TypeDefinition @'
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
public static class BrandNative {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public struct SHFILEINFO {
    public IntPtr hIcon; public int iIcon; public uint dwAttributes;
    [MarshalAs(UnmanagedType.ByValTStr,SizeConst=260)] public string display;
    [MarshalAs(UnmanagedType.ByValTStr,SizeConst=80)] public string type;
  }
  [DllImport("shell32.dll", CharSet=CharSet.Unicode)] static extern IntPtr SHGetFileInfo(string p,uint a,out SHFILEINFO i,uint cb,uint f);
  [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr h);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
  [DllImport("shell32.dll")] static extern int SHGetPropertyStoreForWindow(IntPtr h,ref Guid iid,[MarshalAs(UnmanagedType.Interface)] out IPropertyStore s);
  [StructLayout(LayoutKind.Sequential)] public struct Key { public Guid fmt; public uint pid; public Key(uint p){ fmt=new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");pid=p;} }
  [StructLayout(LayoutKind.Explicit,Size=24)] public struct PV { [FieldOffset(0)] public ushort vt; [FieldOffset(8)] public IntPtr p; }
  [ComImport,Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] public interface IPropertyStore {
    [PreserveSig] int GetCount(out uint n); [PreserveSig] int GetAt(uint n,out Key k); [PreserveSig] int GetValue(ref Key k,out PV v); [PreserveSig] int SetValue(ref Key k,ref PV v); [PreserveSig] int Commit();
  }
  [ComImport,Guid("00021401-0000-0000-C000-000000000046")] class ShellLink {}
  [DllImport("ole32.dll")] static extern int PropVariantClear(ref PV v);
  public static void SetLinkID(string file,string id) {
    object obj=new ShellLink(); var persist=(IPersistFile)obj; persist.Load(file,2);
    var store=(IPropertyStore)obj; var key=new Key(5); var val=new PV{vt=31,p=Marshal.StringToCoTaskMemUni(id)};
    try { Marshal.ThrowExceptionForHR((int)store.SetValue(ref key,ref val)); Marshal.ThrowExceptionForHR((int)store.Commit());persist.Save(file,true); }
    finally { PropVariantClear(ref val);Marshal.ReleaseComObject(obj); }
  }
  public static string LinkID(string file) {
    object obj=new ShellLink(); ((IPersistFile)obj).Load(file,0);var k=new Key(5);PV v;
    try { Marshal.ThrowExceptionForHR((int)((IPropertyStore)obj).GetValue(ref k,out v));try{return Marshal.PtrToStringUni(v.p);}finally{PropVariantClear(ref v);} }
    finally {Marshal.ReleaseComObject(obj);}
  }
  public static string WindowID(IntPtr hwnd) {
    var iid=new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");IPropertyStore s;
    Marshal.ThrowExceptionForHR(SHGetPropertyStoreForWindow(hwnd,ref iid,out s));var k=new Key(5);PV v;
    try { Marshal.ThrowExceptionForHR((int)s.GetValue(ref k,out v));try{return Marshal.PtrToStringUni(v.p);}finally{PropVariantClear(ref v);} }
    finally{Marshal.ReleaseComObject(s);}
  }
  public static void SaveShellIcon(string file,string output) {
    SHFILEINFO info; if(SHGetFileInfo(file,0,out info,(uint)Marshal.SizeOf(typeof(SHFILEINFO)),0x100)==IntPtr.Zero || info.hIcon==IntPtr.Zero) throw new Exception("No shell icon: "+file);
    try{using(var b=Icon.FromHandle(info.hIcon).ToBitmap())b.Save(output,System.Drawing.Imaging.ImageFormat.Png);}finally{DestroyIcon(info.hIcon);}
  }
  public static void SaveWindowIcon(IntPtr hwnd,string output) {
    var icon=SendMessage(hwnd,0x7f,(IntPtr)1,IntPtr.Zero);if(icon==IntPtr.Zero)icon=SendMessage(hwnd,0x7f,IntPtr.Zero,IntPtr.Zero);
    if(icon==IntPtr.Zero)throw new Exception("Window did not expose a native icon");
    using(var b=Icon.FromHandle(icon).ToBitmap())b.Save(output,System.Drawing.Imaging.ImageFormat.Png);
  }
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback,IntPtr data);
  delegate bool EnumProc(IntPtr hwnd,IntPtr data);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
  [StructLayout(LayoutKind.Sequential)] struct Rect {public int left,top,right,bottom;}
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd,out Rect r);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd,System.Text.StringBuilder text,int count);
  public static IntPtr FindMainWindow(int wantedPid) {
    IntPtr found=IntPtr.Zero;
    EnumWindows(delegate(IntPtr h,IntPtr ignored) {uint p;GetWindowThreadProcessId(h,out p);if(p!=(uint)wantedPid)return true;var title=new System.Text.StringBuilder(512);GetWindowText(h,title,512);if(title.ToString()!="轻说"&&!title.ToString().Contains("语音输入"))return true;Rect r;GetWindowRect(h,out r);if(r.right-r.left>=800&&r.bottom-r.top>=550){found=h;return false;}return true;},IntPtr.Zero);
    return found;
  }
  public static bool WindowMatchesProduct(string source,string captured) {
    using(var a=new Bitmap(source))using(var b=new Bitmap(captured)) {
      if(a.Size!=b.Size)return false;
      for(int x=0;x<a.Width;x++)for(int y=0;y<a.Height;y++) {
        var c=a.GetPixel(x,y);var d=b.GetPixel(x,y);if(c.A!=d.A)return false;if(c.A==0)continue;
        if((int)Math.Round(c.R*c.A/255.0)!=d.R||(int)Math.Round(c.G*c.A/255.0)!=d.G||(int)Math.Round(c.B*c.A/255.0)!=d.B)return false;
      }
      return true;
    }
  }
  public static bool SamePixels(string a,string b) {
    using(var x=new Bitmap(a))using(var y=new Bitmap(b)) {
      if(x.Size!=y.Size)return false;
      for(int i=0;i<x.Width;i++)for(int j=0;j<x.Height;j++){if(i<x.Width/2&&j>=x.Height/2)continue;var c=x.GetPixel(i,j);var d=y.GetPixel(i,j);if(c.A==0&&d.A==0)continue;if(c.ToArgb()!=d.ToArgb())return false;}
      return true;
    }
  }
}
'@ -ReferencedAssemblies @('System.Drawing','System.Runtime.InteropServices')
$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut($Shortcut)
$link.TargetPath = $Exe
$link.WorkingDirectory = Split-Path -Parent $Exe
$link.Arguments = '--qingshuo-user-data-dir="' + (Join-Path (Split-Path -Parent $desktop) '.qingshuo-data') + '"'
$link.IconLocation = $Exe + ',0'
$link.Description = '轻说 — 语音输入'
$link.Save()
[BrandNative]::SetLinkID($Shortcut,'com.qingshuo.desktop')
$exeIcon = Join-Path $evidence 'exe-shell-icon.png'
$linkIcon = Join-Path $evidence 'shortcut-shell-icon.png'
$windowIcon = Join-Path $evidence 'window-icon.png'
[BrandNative]::SaveShellIcon($Exe,$exeIcon)
[BrandNative]::SaveShellIcon($Shortcut,$linkIcon)
$result = [ordered]@{exe=$Exe;shortcut=$Shortcut;target=$link.TargetPath;iconLocation=$link.IconLocation;shortcutAppId=[BrandNative]::LinkID($Shortcut);shortcutArtworkMatchesExe=[BrandNative]::SamePixels($exeIcon,$linkIcon)}
$env:QINGSHUO_BRAND_REPORT = Join-Path $evidence 'runtime.json'
$env:QINGSHUO_BRAND_HOLD_MS = '6500'
$env:ELECTRON_RUN_AS_NODE = $null
$dataPath = Join-Path $evidence ('user-data-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
New-Item -ItemType Directory -Path $dataPath -Force | Out-Null
$isolatedConfig = @{settings=@{asrProvider='openai';language='auto';uiLanguage='zh-CN';autoPaste=$false;autoUpdateCheck=$false;autoLearn=$false;launchAtLogin=$false;remoteMicEnabled=$false}} | ConvertTo-Json -Depth 5
[IO.File]::WriteAllText((Join-Path $dataPath 'qingshuo.json'),$isolatedConfig,(New-Object Text.UTF8Encoding $false))
$readyFile = Join-Path $evidence 'window-ready.json'
Remove-Item -LiteralPath $readyFile -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $env:QINGSHUO_BRAND_REPORT -ErrorAction SilentlyContinue
$ownProcess = Start-Process -FilePath $Exe -ArgumentList @('--verify-branding', ('--qingshuo-user-data-dir="' + $dataPath + '"')) -WorkingDirectory (Split-Path -Parent $Exe) -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $evidence 'stdout.log') -RedirectStandardError (Join-Path $evidence 'stderr.log')
$ownProcessHandle = $ownProcess.Handle
try {
  $deadline = [DateTime]::UtcNow.AddSeconds(28)
  $hwnd = [IntPtr]::Zero
  while ([DateTime]::UtcNow -lt $deadline -and !$ownProcess.HasExited) {
    $ownProcess.Refresh()
    if (Test-Path -LiteralPath $readyFile) {
      $ready = Get-Content -LiteralPath $readyFile -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($ready.processId -ne $ownProcess.Id) { throw 'Window handle did not belong to the newly created verifier.' }
      $hwnd = [IntPtr]([Int64]$ready.handle)
    }
    if ($hwnd -ne [IntPtr]::Zero) { break }
    Start-Sleep -Milliseconds 250
  }
  if ($hwnd -eq [IntPtr]::Zero) { throw 'The verification process did not create a main window.' }
  [BrandNative]::SaveWindowIcon($hwnd,$windowIcon)
  $result.windowIconMatchesSourcePixels = [BrandNative]::WindowMatchesProduct((Join-Path $desktop 'build\icon.png'),$windowIcon)
  $result.windowPixelComparison = 'GDI export RGB equals source RGB multiplied by alpha; alpha must match exactly.'
  $result.windowAppId = [BrandNative]::WindowID($hwnd)
  $result.windowHandle = $hwnd.ToInt64()
  $result.shortcutComparison = 'Windows shortcut arrow overlay in lower-left quadrant is excluded; all other pixels must match.'
  $result.ownProcessId = $ownProcess.Id
  $result.existingProcessesTouched = $false
  $ownProcess.WaitForExit(45000) | Out-Null
  if (!$ownProcess.HasExited) { throw 'The verification process did not exit within its own deadline.' }
  $result.exitCode = $ownProcess.ExitCode
  $result.runtime = Get-Content -LiteralPath $env:QINGSHUO_BRAND_REPORT -Raw -Encoding UTF8 | ConvertFrom-Json
  $result.ok = $result.windowIconMatchesSourcePixels -and $result.shortcutArtworkMatchesExe -and $result.shortcutAppId -eq 'com.qingshuo.desktop' -and $result.windowAppId -eq 'com.qingshuo.desktop' -and $result.runtime.ok -and $result.runtime.noVisibleOrFocusedWindows -and $result.runtime.offline -and $result.exitCode -eq 0
  $result | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $evidence 'native-icons.json') -Encoding utf8
  $result | ConvertTo-Json -Depth 8
  if (!$result.ok) { throw 'Native branding verification failed; see native-icons.json.' }
} finally {
  # Only this newly created verification child can be closed here.
  if (!$ownProcess.HasExited) { $ownProcess.Kill() }
}
