Attribute VB_Name = "GS1_128"
Option Explicit

' Word for Windows; barcode data and pixels stay in the document.
' Import BOTH GS1_128.bas and GS1Events.cls into the same VBA project.
Private Const FNC1 As String = "~"
Private Const TAG As String = "GS1-128|"
Private eventSink As GS1Events

Public Sub AutoExec()
    EnableGS1Editing
End Sub
Public Sub AutoOpen()
    EnableGS1Editing
End Sub
Public Sub EnableGS1Editing()
    If eventSink Is Nothing Then Set eventSink = New GS1Events
    Set eventSink.App = Application
End Sub

Public Sub InsertGS1128()
    Dim inputText As String, widthText As String, heightText As String, alignText As String
    Dim data As String, hri As String, codes As Collection
    Dim widthMM As Double, barMM As Double, units As Long, totalHeight As Double
    Dim tmp As String, r As Range, pic As InlineShape, align As Long, fraction As Long
    On Error GoTo Failed
    EnableGS1Editing
    inputText = InputBox(U("0412 0432 0435 0434 0438 0442 0435 0020 0434 0430 043D 043D 044B 0435 0020 0441 0020 0041 0049 0020 0432 0020 0441 043A 043E 0431 043A 0430 0445 003A") & vbCrLf & _
        "(01)09506000134352(17)270531(10)ABC123", "GS1-128", "(01)09506000134352(17)270531(10)ABC123")
    If Len(inputText) = 0 Then Exit Sub
    ParseElements inputText, data, hri
    Set codes = Encode128(data): units = SymbolWidth(codes)
    widthText = InputBox(U("0428 0438 0440 0438 043D 0430 0020 043A 043E 0434 0430 0020 0441 0020 043F 043E 043B 044F 043C 0438 002C 0020 043C 043C 0020 0028 0032 0030 2013 0031 0036 0035 0029 003A"), "GS1-128", "80")
    If Len(widthText) = 0 Then Exit Sub
    widthMM = ReadNumber(widthText, 20, 165)
    heightText = InputBox(U("0412 044B 0441 043E 0442 0430 0020 0448 0442 0440 0438 0445 043E 0432 002C 0020 043C 043C 0020 0028 0035 2013 0031 0030 0030 0029 003A"), "GS1-128", "25")
    If Len(heightText) = 0 Then Exit Sub
    barMM = ReadNumber(heightText, 5, 100)
    alignText = InputBox(U("0412 044B 0440 0430 0432 043D 0438 0432 0430 043D 0438 0435 003A 0020 0031 0020 2014 0020 0441 043B 0435 0432 0430 002C 0020 0032 0020 2014 0020 043F 043E 0020 0446 0435 043D 0442 0440 0443 002C 0020 0033 0020 2014 0020 0441 043F 0440 0430 0432 0430 003A"), "GS1-128", "1")
    If Len(alignText) = 0 Then Exit Sub
    Select Case Trim$(alignText)
        Case "1": align = wdAlignParagraphLeft
        Case "2": align = wdAlignParagraphCenter
        Case "3": align = wdAlignParagraphRight
        Case Else: Err.Raise vbObjectError + 100, , U("0412 044B 0431 0435 0440 0438 0442 0435 0020 0031 002C 0020 0032 0020 0438 043B 0438 0020 0033 002E")
    End Select
    totalHeight = barMM + 13# * widthMM / units
    fraction = CLng(10000# * barMM / totalHeight)
    tmp = NewTempFile()
    WriteBitmap tmp, codes, hri, widthMM, totalHeight, fraction
    Set r = Selection.Range.Duplicate: r.Collapse wdCollapseEnd
    Set pic = ActiveDocument.InlineShapes.AddPicture(FileName:=tmp, LinkToFile:=False, SaveWithDocument:=True, Range:=r)
    pic.LockAspectRatio = False
    pic.Width = CentimetersToPoints(widthMM / 10#)
    pic.Height = CentimetersToPoints(totalHeight / 10#)
    pic.AlternativeText = TAG & hri & "|" & fraction
    pic.Range.ParagraphFormat.Alignment = align
    Kill tmp
    Exit Sub
Failed:
    ShowErrorAndRemove tmp, Err.Description
End Sub

' Public fallback: select the barcode, then run this macro via Alt+F8.
Public Sub EditGS1128()
    If Not EditSelectedGS1(Selection, True) Then
        MsgBox U("0412 044B 0434 0435 043B 0438 0442 0435 0020 0448 0442 0440 0438 0445 043A 043E 0434 0020 043D 043E 0432 043E 0439 0020 0432 0435 0440 0441 0438 0438 0020 043E 0434 0438 043D 0430 0440 043D 044B 043C 0020 0449 0435 043B 0447 043A 043E 043C 002E"), vbInformation, "GS1-128"
    End If
End Sub

' Called by the application event and by the fallback macro.
Public Function EditSelectedGS1(ByVal sel As Selection, ByVal showErrors As Boolean) As Boolean
    Dim oldInline As InlineShape, newInline As InlineShape
    Dim oldShape As Shape, newShape As Shape, isFloating As Boolean
    Dim meta As String, parts As Variant, inputText As String, data As String, hri As String
    Dim codes As Collection, tmp As String, r As Range, w As Single, h As Single
    Dim fraction As Long, leftPos As Single, topPos As Single, wrap As Long
    Dim relH As Long, relV As Long, committed As Boolean, errorText As String
    On Error GoTo Failed
    On Error Resume Next
    If sel.InlineShapes.Count = 1 Then Set oldInline = sel.InlineShapes(1)
    If oldInline Is Nothing Then
        If sel.ShapeRange.Count = 1 Then Set oldShape = sel.ShapeRange(1)
    End If
    On Error GoTo Failed
    If Not oldInline Is Nothing Then
        meta = oldInline.AlternativeText
        w = oldInline.Width: h = oldInline.Height
    ElseIf Not oldShape Is Nothing Then
        isFloating = True
        meta = oldShape.AlternativeText
        w = oldShape.Width: h = oldShape.Height
    Else
        Exit Function
    End If
    If Left$(meta, Len(TAG)) <> TAG Then Exit Function
    EditSelectedGS1 = True ' A recognised barcode; suppress Word's default double-click action.
    parts = Split(meta, "|")
    If UBound(parts) <> 2 Then Err.Raise vbObjectError + 112, , "Invalid GS1-128 metadata."
    fraction = CLng(parts(2))
    If fraction < 1 Or fraction > 9999 Then Err.Raise vbObjectError + 112, , "Invalid GS1-128 metadata."
    inputText = InputBox(U("0418 0437 043C 0435 043D 0438 0442 0435 0020 0434 0430 043D 043D 044B 0435 0020 0448 0442 0440 0438 0445 043A 043E 0434 0430 003A"), "GS1-128", parts(1))
    If Len(inputText) = 0 Then Exit Function
    ParseElements inputText, data, hri
    Set codes = Encode128(data)
    tmp = NewTempFile()
    WriteBitmap tmp, codes, hri, w * 25.4 / 72#, h * 25.4 / 72#, fraction
    If isFloating Then
        Set r = oldShape.Anchor.Duplicate
        leftPos = oldShape.Left: topPos = oldShape.Top: wrap = oldShape.WrapFormat.Type
        relH = oldShape.RelativeHorizontalPosition: relV = oldShape.RelativeVerticalPosition
        Set newShape = ActiveDocument.Shapes.AddPicture(FileName:=tmp, LinkToFile:=False, SaveWithDocument:=True, Anchor:=r)
        newShape.LockAspectRatio = False
        newShape.Width = w: newShape.Height = h
        newShape.RelativeHorizontalPosition = relH: newShape.RelativeVerticalPosition = relV
        newShape.Left = leftPos: newShape.Top = topPos: newShape.WrapFormat.Type = wrap
        newShape.AlternativeText = TAG & hri & "|" & fraction
        oldShape.Delete
        committed = True
        newShape.Select
    Else
        Set r = oldInline.Range.Duplicate: r.Collapse wdCollapseStart
        Set newInline = ActiveDocument.InlineShapes.AddPicture(FileName:=tmp, LinkToFile:=False, SaveWithDocument:=True, Range:=r)
        newInline.LockAspectRatio = False
        newInline.Width = w: newInline.Height = h
        newInline.AlternativeText = TAG & hri & "|" & fraction
        oldInline.Delete
        committed = True
        newInline.Select
    End If
    On Error Resume Next
    Kill tmp
    Exit Function
Failed:
    errorText = Err.Description
    On Error Resume Next
    If Not committed Then
        If Not newInline Is Nothing Then newInline.Delete
        If Not newShape Is Nothing Then newShape.Delete
    End If
    If showErrors Or EditSelectedGS1 Then ShowErrorAndRemove tmp, errorText
End Function

Private Sub ShowErrorAndRemove(ByVal tmp As String, ByVal message As String)
    On Error Resume Next
    If Len(tmp) > 0 Then Kill tmp
    MsgBox message, vbExclamation, "GS1-128"
End Sub

Private Function NewTempFile() As String
    Randomize
    Do
        NewTempFile = Environ$("TEMP") & "\gs1word_" & Format$(Now, "yyyymmddhhnnss") & "_" & CStr(Int(Rnd() * 1000000)) & ".bmp"
    Loop While Len(Dir$(NewTempFile)) > 0
End Function

' Parse explicit (AI)value elements. Brackets are delimiters, never encoded.
Private Sub ParseElements(ByVal inputText As String, ByRef data As String, ByRef hri As String)
    Dim pos As Long, closePos As Long, nextPos As Long, n As Long
    Dim ai As String, value As String, fixedLen As Long, maxLen As Long
    Dim numericOnly As Boolean, variable As Boolean, c As String, i As Long
    pos = 1: data = "": hri = ""
    Do While pos <= Len(inputText)
        If Mid$(inputText, pos, 1) <> "(" Then Err.Raise vbObjectError + 101, , U("041E 0436 0438 0434 0430 0435 0442 0441 044F 0020 0028 0041 0049 0029 0020 043D 0430 0020 043F 043E 0437 0438 0446 0438 0438 0020") & pos
        closePos = InStr(pos + 1, inputText, ")")
        If closePos = 0 Then Err.Raise vbObjectError + 102, , U("041D 0435 0020 043D 0430 0439 0434 0435 043D 0430 0020 0437 0430 043A 0440 044B 0432 0430 044E 0449 0430 044F 0020 0441 043A 043E 0431 043A 0430 0020 0041 0049 002E")
        ai = Mid$(inputText, pos + 1, closePos - pos - 1)
        nextPos = InStr(closePos + 1, inputText, "(")
        If nextPos = 0 Then nextPos = Len(inputText) + 1
        value = Mid$(inputText, closePos + 1, nextPos - closePos - 1)
        fixedLen = 0: maxLen = 0: numericOnly = True: variable = False
        Select Case ai
            Case "00": fixedLen = 18
            Case "01", "02": fixedLen = 14
            Case "11", "13", "15", "17": fixedLen = 6
            Case "10", "21": variable = True: maxLen = 20: numericOnly = False
            Case "30", "37": variable = True: maxLen = 8
            Case Else
                If Len(ai) = 4 And (Left$(ai, 3) = "310" Or Left$(ai, 3) = "320") And IsDigits(Right$(ai, 1)) And Right$(ai, 1) <= "5" Then
                    fixedLen = 6
                Else
                    Err.Raise vbObjectError + 103, , U("041D 0435 043F 043E 0434 0434 0435 0440 0436 0438 0432 0430 0435 043C 044B 0439 0020 0041 0049 003A 0020") & ai
                End If
        End Select
        n = Len(value)
        If (Not variable And n <> fixedLen) Or (variable And (n < 1 Or n > maxLen)) Then _
            Err.Raise vbObjectError + 104, , U("041D 0435 0432 0435 0440 043D 0430 044F 0020 0434 043B 0438 043D 0430 0020 0437 043D 0430 0447 0435 043D 0438 044F 0020 0041 0049 0020 0028") & ai & ")."
        If numericOnly Then
            If Not IsDigits(value) Then Err.Raise vbObjectError + 105, , "AI (" & ai & U("0029 003A 0020 0434 043E 043F 0443 0441 0442 0438 043C 044B 0020 0442 043E 043B 044C 043A 043E 0020 0446 0438 0444 0440 044B 002E")
        Else
            ' Deliberately restricted subset of GS1 character set 82.
            For i = 1 To n
                c = Mid$(value, i, 1)
                If InStr(1, "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-", c, vbBinaryCompare) = 0 Then _
                    Err.Raise vbObjectError + 106, , "AI (" & ai & U("0029 003A 0020 0434 043E 043F 0443 0441 0442 0438 043C 044B 0020 0442 043E 043B 044C 043A 043E 0020 043B 0430 0442 0438 043D 0441 043A 0438 0435 0020 0431 0443 043A 0432 044B 002C 0020 0446 0438 0444 0440 044B 0020 0438 0020 0434 0435 0444 0438 0441 002E")
            Next i
        End If
        If ai = "00" Or ai = "01" Or ai = "02" Then
            If Not ValidCheckDigit(value) Then Err.Raise vbObjectError + 107, , U("041D 0435 0432 0435 0440 043D 0430 044F 0020 043A 043E 043D 0442 0440 043E 043B 044C 043D 0430 044F 0020 0446 0438 0444 0440 0430 0020 0047 0053 0031 0020 0434 043B 044F 0020 0041 0049 0020 0028") & ai & ")."
        End If
        data = data & ai & value
        hri = hri & "(" & ai & ")" & value
        If variable And nextPos <= Len(inputText) Then data = data & FNC1
        pos = nextPos
    Loop
    If Len(data) = 0 Or Len(data) > 48 Then Err.Raise vbObjectError + 108, , U("0414 043B 0438 043D 0430 0020 0434 0430 043D 043D 044B 0445 0020 0434 043E 043B 0436 043D 0430 0020 0431 044B 0442 044C 0020 043E 0442 0020 0031 0020 0434 043E 0020 0034 0038 0020 0441 0438 043C 0432 043E 043B 043E 0432 002C 0020 0432 043A 043B 044E 0447 0430 044F 0020 0440 0430 0437 0434 0435 043B 0438 0442 0435 043B 0438 0020 0046 004E 0043 0031 002E")
End Sub

Private Function IsDigits(ByVal s As String) As Boolean
    Dim i As Long, a As Long
    If Len(s) = 0 Then Exit Function
    For i = 1 To Len(s)
        a = AscW(Mid$(s, i, 1))
        If a < 48 Or a > 57 Then Exit Function
    Next i
    IsDigits = True
End Function

Private Function ValidCheckDigit(ByVal s As String) As Boolean
    Dim i As Long, weight As Long, sum As Long
    weight = 3
    For i = Len(s) - 1 To 1 Step -1
        sum = sum + (AscW(Mid$(s, i, 1)) - 48) * weight
        If weight = 3 Then weight = 1 Else weight = 3
    Next i
    ValidCheckDigit = ((10 - (sum Mod 10)) Mod 10 = AscW(Right$(s, 1)) - 48)
End Function

' Code 128 C for pairs of digits, B for letters/odd digits. FNC1 is code 102.
Private Function Encode128(ByVal data As String) As Collection
    Dim result As New Collection, i As Long, run As Long, codeSet As String
    Dim c As String, checksum As Long, k As Long
    result.Add 105 ' Start C
    result.Add 102 ' GS1 FNC1 immediately after start
    codeSet = "C": i = 1
    Do While i <= Len(data)
        c = Mid$(data, i, 1)
        If c = FNC1 Then
            result.Add 102
            i = i + 1
        ElseIf codeSet = "C" Then
            If i < Len(data) And IsDigits(Mid$(data, i, 2)) Then
                result.Add CLng(Mid$(data, i, 2))
                i = i + 2
            Else
                result.Add 100 ' switch to B
                codeSet = "B"
            End If
        Else
            run = 0
            Do While i + run <= Len(data)
                If Not IsDigits(Mid$(data, i + run, 1)) Then Exit Do
                run = run + 1
            Loop
            If run >= 4 Then
                result.Add 99 ' switch to C
                codeSet = "C"
            Else
                result.Add AscW(c) - 32
                i = i + 1
            End If
        End If
    Loop
    checksum = CLng(result(1))
    For k = 2 To result.Count
        checksum = checksum + CLng(result(k)) * (k - 1)
    Next k
    result.Add checksum Mod 103
    result.Add 106 ' stop
    Set Encode128 = result
End Function

Private Function SymbolWidth(ByVal codes As Collection) As Long
    ' 10X quiet zone on each side, 11X per codeword, 13X stop.
    SymbolWidth = 20 + (codes.Count - 1) * 11 + 13
End Function

Private Function Patterns() As Variant
    Patterns = Split("212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 " & _
        "112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 " & _
        "311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 " & _
        "112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 " & _
        "313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 " & _
        "314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 " & _
        "122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 " & _
        "124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 " & _
        "114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112", " ")
End Function

' 1-bit BMP, eight pixels per X module, plus bitmap human-readable text.
' It is embedded in Word, not linked to the temporary file. No SVG filter needed.
Private Sub WriteBitmap(ByVal path As String, ByVal codes As Collection, ByVal hri As String, _
                        ByVal widthMM As Double, ByVal heightMM As Double, ByVal fraction As Long)
    Dim units As Long, pixelWidth As Long, pixelHeight As Long, barHeight As Long
    Dim rowBytes As Long, imageBytes As Long, fileSize As Long, x As Long, y As Long
    Dim p As Variant, item As Variant, pattern As String, j As Long, k As Long, barX As Long
    Dim bars() As Byte, blank() As Byte, row() As Byte, fonts As String
    Dim textScale As Long, textY As Long, textX As Long, glyphY As Long, glyph As Long
    Dim charIndex As Long, col As Long, dx As Long, px As Long, byteIndex As Long
    Dim f As Integer, opened As Boolean, v As Long, wordValue As Integer
    Dim errorNumber As Long, errorText As String
    On Error GoTo Failed
    units = SymbolWidth(codes): pixelWidth = units * 8
    If widthMM <= 0 Or heightMM <= 0 Then Err.Raise vbObjectError + 113, , "Invalid picture dimensions."
    pixelHeight = CLng(pixelWidth * heightMM / widthMM)
    If pixelHeight < 16 Or pixelHeight > 50000 Then Err.Raise vbObjectError + 114, , "Picture proportions are too extreme; resize before editing."
    barHeight = CLng(pixelHeight * fraction / 10000#)
    If barHeight < 1 Or barHeight >= pixelHeight Then Err.Raise vbObjectError + 115, , "Picture height is too small."
    rowBytes = ((pixelWidth + 31) \ 32) * 4
    imageBytes = rowBytes * pixelHeight: fileSize = 62 + imageBytes
    ReDim bars(0 To rowBytes - 1): ReDim blank(0 To rowBytes - 1): ReDim row(0 To rowBytes - 1)
    p = Patterns(): barX = 10
    For Each item In codes
        pattern = p(CLng(item))
        For j = 1 To Len(pattern)
            k = CLng(Mid$(pattern, j, 1))
            If j Mod 2 = 1 Then
                For x = barX To barX + k - 1
                    bars(x) = 255 ' one byte = one X module, eight black pixels
                Next x
            End If
            barX = barX + k
        Next j
    Next item
    fonts = FontData()
    textScale = (pixelWidth - 160) \ (Len(hri) * 8)
    If textScale > 8 Then textScale = 8
    If textScale < 1 Then textScale = 1
    If 8 * textScale > pixelHeight - barHeight - 4 Then textScale = (pixelHeight - barHeight - 4) \ 8
    If textScale < 1 Then Err.Raise vbObjectError + 116, , "Not enough height for barcode text; resize before editing."
    textY = barHeight + (pixelHeight - barHeight - 8 * textScale) \ 2
    textX = (pixelWidth - Len(hri) * 8 * textScale) \ 2
    If textX < 0 Then Err.Raise vbObjectError + 117, , "Barcode is too narrow for its text."
    f = FreeFile: Open path For Binary Access Write As #f: opened = True
    wordValue = &H4D42: Put #f, , wordValue ' BM
    Put #f, , fileSize
    v = 0: Put #f, , v ' reserved
    v = 62: Put #f, , v ' pixel offset
    v = 40: Put #f, , v ' BITMAPINFOHEADER
    Put #f, , pixelWidth: Put #f, , pixelHeight
    wordValue = 1: Put #f, , wordValue ' planes
    Put #f, , wordValue ' one bit per pixel
    v = 0: Put #f, , v ' BI_RGB
    Put #f, , imageBytes
    v = 11811: Put #f, , v: Put #f, , v ' nominal 300 DPI
    v = 2: Put #f, , v: Put #f, , v ' palette size
    v = &HFFFFFF: Put #f, , v ' index 0 = white
    v = 0: Put #f, , v ' index 1 = black
    For y = pixelHeight - 1 To 0 Step -1 ' BMP is bottom-up
        If y < barHeight Then
            Put #f, , bars
        ElseIf y >= textY And y < textY + 8 * textScale Then
            For x = 0 To rowBytes - 1: row(x) = 0: Next x
            glyphY = (y - textY) \ textScale
            For charIndex = 1 To Len(hri)
                glyph = CLng("&H" & Mid$(fonts, (AscW(Mid$(hri, charIndex, 1)) - 32) * 16 + glyphY * 2 + 1, 2))
                For col = 0 To 7
                    If (glyph And (2 ^ col)) <> 0 Then
                        For dx = 0 To textScale - 1
                            px = textX + (charIndex - 1) * 8 * textScale + col * textScale + dx
                            byteIndex = px \ 8
                            row(byteIndex) = row(byteIndex) Or CByte(2 ^ (7 - (px Mod 8)))
                        Next dx
                    End If
                Next col
            Next charIndex
            Put #f, , row
        Else
            Put #f, , blank
        End If
    Next y
    Close #f
    Exit Sub
Failed:
    errorNumber = Err.Number: errorText = Err.Description
    On Error Resume Next
    If opened Then Close #f
    On Error GoTo 0
    Err.Raise errorNumber, , errorText
End Sub

' Public domain font8x8_basic by Daniel Hepper (IBM/Marcel Sondaar bitmap).
Private Function FontData() As String
    FontData = FontData & "0000000000000000183C3C1818001800363600000000000036367F367F3636000C3E031E301F0C00"
    FontData = FontData & "006333180C6663001C361C6E3B336E000606030000000000180C0606060C1800060C1818180C0600"
    FontData = FontData & "00663CFF3C660000000C0C3F0C0C000000000000000C0C060000003F0000000000000000000C0C00"
    FontData = FontData & "6030180C060301003E63737B6F673E000C0E0C0C0C0C3F001E33301C06333F001E33301C30331E00"
    FontData = FontData & "383C36337F3078003F031F3030331E001C06031F33331E003F3330180C0C0C001E33331E33331E00"
    FontData = FontData & "1E33333E30180E00000C0C00000C0C00000C0C00000C0C06180C0603060C180000003F00003F0000"
    FontData = FontData & "060C1830180C06001E3330180C000C003E637B7B7B031E000C1E33333F3333003F66663E66663F00"
    FontData = FontData & "3C66030303663C001F36666666361F007F46161E16467F007F46161E16060F003C66030373667C00"
    FontData = FontData & "3333333F333333001E0C0C0C0C0C1E007830303033331E006766361E366667000F06060646667F00"
    FontData = FontData & "63777F7F6B63630063676F7B736363001C36636363361C003F66663E06060F001E3333333B1E3800"
    FontData = FontData & "3F66663E366667001E33070E38331E003F2D0C0C0C0C1E003333333333333F0033333333331E0C00"
    FontData = FontData & "6363636B7F7763006363361C1C3663003333331E0C0C1E007F6331184C667F001E06060606061E00"
    FontData = FontData & "03060C18306040001E18181818181E00081C36630000000000000000000000FF0C0C180000000000"
    FontData = FontData & "00001E303E336E000706063E66663B0000001E3303331E003830303e33336E0000001E333f031E00"
    FontData = FontData & "1C36060f06060F0000006E33333E301F0706366E666667000C000E0C0C0C1E00300030303033331E"
    FontData = FontData & "070666361E3667000E0C0C0C0C0C1E000000337F7F6B630000001F333333330000001E3333331E00"
    FontData = FontData & "00003B66663E060F00006E33333E307800003B6E66060F0000003E031E301F00080C3E0C0C2C1800"
    FontData = FontData & "0000333333336E0000003333331E0C000000636B7F7F3600000063361C36630000003333333E301F"
    FontData = FontData & "00003F190C263F00380C0C070C0C38001818180018181800070C0C380C0C07006E3B000000000000"
End Function

Private Function ReadNumber(ByVal s As String, ByVal lo As Double, ByVal hi As Double) As Double
    Dim decimalSep As String, normalized As String
    decimalSep = Mid$(CStr(1.5), 2, 1)
    normalized = Replace$(Replace$(Trim$(s), ".", decimalSep), ",", decimalSep)
    If Not IsNumeric(normalized) Then Err.Raise vbObjectError + 109, , U("0412 0432 0435 0434 0438 0442 0435 0020 0447 0438 0441 043B 043E 0020 0432 0020 043C 0438 043B 043B 0438 043C 0435 0442 0440 0430 0445 002E")
    ReadNumber = CDbl(normalized)
    If ReadNumber < lo Or ReadNumber > hi Then Err.Raise vbObjectError + 110, , U("0427 0438 0441 043B 043E 0020 0432 043D 0435 0020 0434 0438 0430 043F 0430 0437 043E 043D 0430 003A 0020") & lo & " - " & hi & " mm."
End Function

' Decode Unicode hex code points without depending on the VBA editor code page.
Private Function U(ByVal hexCodes As String) As String
    Dim parts As Variant, part As Variant
    parts = Split(hexCodes, " ")
    For Each part In parts
        U = U & ChrW$(CLng("&H" & part))
    Next part
End Function

' Run from Word's macro dialog to exercise the actual VBA encoder without inserting a picture.
Public Sub TestGS1128()
    Dim data As String, hri As String, codes As Collection, p As Variant
    Dim i As Long, sum As Long, j As Long
    On Error GoTo Failed
    ParseElements "(01)09506000134352(17)270531(10)ABC123", data, hri
    Check data = "01095060001343521727053110ABC123", "parse fixed/variable"
    Check hri = "(01)09506000134352(17)270531(10)ABC123", "HRI"
    Set codes = Encode128(data)
    CheckCodes codes, "105,102,1,9,50,60,0,13,43,52,17,27,5,31,10,100,33,34,35,17,18,19,23,106"
    ParseElements "(10)ABC(17)270531", data, hri
    Check data = "10ABC~17270531", "separator after variable AI"
    Set codes = Encode128(data)
    CheckCodes codes, "105,102,10,100,33,34,35,102,99,17,27,5,31,99,106"
    ParseElements "(10)A1(21)Z", data, hri
    Set codes = Encode128(data)
    CheckCodes codes, "105,102,10,100,33,17,102,18,17,58,80,106"
    Check Rejects("(01)09506000134353"), "GTIN check digit"
    Check Rejects("(17)12345"), "fixed length"
    Check Rejects("(3106)123456"), "invalid AI"
    Check Rejects("(10)A B"), "invalid character"
    p = Patterns()
    Check UBound(p) = 106, "pattern count"
    For i = 0 To 106
        sum = 0
        For j = 1 To Len(p(i))
            sum = sum + CLng(Mid$(p(i), j, 1))
        Next j
        If i = 106 Then
            Check Len(p(i)) = 7 And sum = 13, "stop pattern"
        Else
            Check Len(p(i)) = 6 And sum = 11, "pattern " & i
        End If
    Next i
    TestBitmap
    MsgBox "GS1-128 self-test: OK", vbInformation
    Exit Sub
Failed:
    MsgBox "GS1-128 self-test: " & Err.Description, vbCritical
End Sub

Private Sub Check(ByVal condition As Boolean, ByVal label As String)
    If Not condition Then Err.Raise vbObjectError + 111, , label
End Sub

Private Sub CheckCodes(ByVal codes As Collection, ByVal expected As String)
    Dim actual As String, c As Variant
    For Each c In codes
        If Len(actual) > 0 Then actual = actual & ","
        actual = actual & CStr(c)
    Next c
    Check actual = expected, "codewords: " & actual
End Sub

Private Function Rejects(ByVal text As String) As Boolean
    Dim data As String, hri As String
    On Error GoTo BadInput
    ParseElements text, data, hri
    Exit Function
BadInput:
    Rejects = True
End Function

' Exercises the real BMP writer and verifies its header and first bar row.
Private Sub TestBitmap()
    Dim data As String, hri As String, tmp As String, codes As Collection
    Dim f As Integer, magic As Integer, width As Long, height As Long, rowBytes As Long
    Dim firstByte As Byte, firstBar As Byte, lastByte As Byte, openFile As Boolean
    Dim errorText As String, errorNumber As Long
    On Error GoTo Failed
    ParseElements "(01)09506000134352", data, hri
    Set codes = Encode128(data)
    tmp = NewTempFile()
    WriteBitmap tmp, codes, hri, 80, 28, 8500
    f = FreeFile: Open tmp For Binary Access Read As #f: openFile = True
    Get #f, 1, magic
    Get #f, 19, width
    Get #f, 23, height
    Check magic = &H4D42, "BMP signature"
    Check width = SymbolWidth(codes) * 8 And height > 0, "BMP dimensions"
    rowBytes = ((width + 31) \ 32) * 4
    Get #f, LOF(f) - rowBytes + 1, firstByte
    Get #f, LOF(f) - rowBytes + 11, firstBar
    Get #f, LOF(f) - rowBytes + width \ 8, lastByte
    Check firstByte = 0 And firstBar = 255 And lastByte = 0, "BMP bars and quiet zones"
    Close #f: openFile = False
    Kill tmp
    Exit Sub
Failed:
    errorNumber = Err.Number: errorText = Err.Description
    On Error Resume Next
    If openFile Then Close #f
    If Len(tmp) > 0 Then Kill tmp
    On Error GoTo 0
    Err.Raise errorNumber, , errorText
End Sub
