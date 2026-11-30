param(
  [string]$Executable = (Join-Path $PSScriptRoot '..\desktop\src-tauri\target\release\frontsmith-office.exe')
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
$binary = (Resolve-Path -LiteralPath $Executable).Path
$fixture = Join-Path ([IO.Path]::GetTempPath()) ('frontsmith-window-' + [Guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($fixture) | Out-Null
$env:FRONTSMITH_DATA_ROOT = Join-Path $fixture 'data'
$env:FRONTSMITH_BUSINESS_ROOT = Join-Path $fixture 'business'
$env:FRONTSMITH_CODEX_HOST_ROOT = Join-Path $fixture 'host'
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $fixture 'webview'
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--use-fake-device-for-media-stream --use-fake-ui-for-media-stream'
$wanted = 'Окно синтетической компании'
function Wait-Control([string]$name,[string]$type,[int]$seconds=90) {
  $until = [DateTime]::UtcNow.AddSeconds($seconds)
  do {
    $window.Refresh()
    if ($window.HasExited) { throw "Окно закрылось до появления $name" }
    if ($window.MainWindowHandle -ne 0) {
      $surface = [Windows.Automation.AutomationElement]::FromHandle($window.MainWindowHandle)
      $condition = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,$name)
      $found = $surface.FindAll([Windows.Automation.TreeScope]::Descendants,$condition) | Where-Object {$_.Current.ControlType.ProgrammaticName -eq ('ControlType.'+$type)} | Select-Object -First 1
      if ($found) { return $found }
    }
    Start-Sleep -Milliseconds 300
  } until ([DateTime]::UtcNow -gt $until)
  throw "В окне не появился элемент '$name'. Каталог проверки $fixture"
}
function Invoke-Control($element) { $element.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke() }
for ($run = 1; $run -le 2; $run++) {
  $window = Start-Process -FilePath $binary -PassThru -WindowStyle Hidden
  try {
    if ($run -eq 1) {
      $field = Wait-Control 'Название компании' 'Edit'
      $field.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue($wanted)
      Invoke-Control (Wait-Control 'Подготовить офис' 'Button')
    }
    Invoke-Control (Wait-Control 'Открыть офисную панель' 'Hyperlink' 420)
    $null = Wait-Control 'Настроить компанию' 'Button'
    $null = Wait-Control 'Создать вкладку' 'Button'
    $null = Wait-Control 'Сослаться на обсуждение' 'Button'
    if($run -eq 1){
      Invoke-Control (Wait-Control 'Диктовать' 'Button')
      Invoke-Control (Wait-Control 'Завершить' 'Button')
      $field=Wait-Control 'Сообщение' 'Edit'
      $until=[DateTime]::UtcNow.AddSeconds(10)
      do { $value=$field.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).Current.Value; if($value -match 'Тестовая расшифровка'){break}; Start-Sleep -Milliseconds 150 } until ([DateTime]::UtcNow -gt $until)
      if($value -notmatch 'Тестовая расшифровка'){throw 'WebView2 не вернул тестовый черновик'}
    }
    $profile=Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $env:FRONTSMITH_BUSINESS_ROOT 'business.json') | ConvertFrom-Json
    if($profile.businessName -ne $wanted){throw 'Не сохранился профиль компании'}
    Write-Output "PASS Tauri WebView2 run $run"
  } finally {
    $window.Refresh()
    if(!$window.HasExited){ $null=$window.CloseMainWindow();if(!$window.WaitForExit(15000)){throw 'Оболочка не завершила свои службы'} }
  }
}
Write-Output "Synthetic evidence $fixture"

