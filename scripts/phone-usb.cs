using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;

// The interfaces below preserve the method order from PortableDeviceApi.h
// and PortableDeviceTypes.h. Unused methods reserve their vtable slots.
public static class PhomaxUsb
{
    private const string DeviceManagerClass = "0af10cec-2ecd-4b92-9581-34f6ae0637f3";
    private const string DeviceClass = "f7c0039a-4762-488a-b4b3-760ef9a1ba9b";
    private const string ValuesClass = "0c15d503-d017-47ce-9016-7b3f978721cc";
    private const string ObjectProperties = "ef6b490d-5cd8-437a-affc-da8b60ee4a3c";
    private static readonly Guid StorageCategory = new Guid("23f05bbc-15de-4c2a-a55b-a9af5ce412ef");
    private static readonly Guid FolderType = new Guid("27e2e392-a111-48e0-ab0c-e17705a05f85");
    private static readonly Guid VideoType = new Guid("9261b03c-3d78-4519-85e3-02c5e1f50bb9");
    private static readonly Guid FolderFormat = new Guid("30010000-ae6c-4804-98ba-c57b46965fe7");
    private static readonly Guid Mp4Format = new Guid("b9820000-ae6c-4804-98ba-c57b46965fe7");

    public sealed class Phone
    {
        public string id { get; set; }
        public string name { get; set; }
    }

    private static T Create<T>(string classId)
    {
        return (T)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid(classId), true));
    }

    public static List<Phone> List()
    {
        var manager = Create<IDeviceManager>(DeviceManagerClass);
        manager.RefreshDeviceList();
        uint count = 0;
        manager.GetDevices(IntPtr.Zero, ref count);
        var phones = new List<Phone>();
        if (count == 0) return phones;
        var capacity = checked((int)count);
        var pointers = Marshal.AllocCoTaskMem(checked(capacity * IntPtr.Size));
        try
        {
            for (int index = 0; index < capacity; index++)
                Marshal.WriteIntPtr(pointers, index * IntPtr.Size, IntPtr.Zero);
            manager.GetDevices(pointers, ref count);
            for (int index = 0; index < Math.Min(capacity, (int)count); index++)
            {
                string id = Marshal.PtrToStringUni(Marshal.ReadIntPtr(pointers, index * IntPtr.Size));
                if (id == null || !id.StartsWith(@"\\?\usb#", StringComparison.OrdinalIgnoreCase)) continue;
                uint size = 0;
                manager.GetDeviceFriendlyName(id, null, ref size);
                string name = "Thiết bị USB " + (phones.Count + 1);
                if (size > 0)
                {
                    var buffer = new StringBuilder(checked((int)size));
                    if (manager.GetDeviceFriendlyName(id, buffer, ref size) >= 0 && buffer.Length > 0)
                        name = buffer.ToString();
                }
                phones.Add(new Phone { id = id, name = name });
            }
            return phones;
        }
        finally
        {
            for (int index = 0; index < capacity; index++)
                Marshal.FreeCoTaskMem(Marshal.ReadIntPtr(pointers, index * IntPtr.Size));
            Marshal.FreeCoTaskMem(pointers);
        }
    }

    public static string Send(string deviceId, string source)
    {
        var phone = List().Find(item => String.Equals(item.id, deviceId, StringComparison.OrdinalIgnoreCase));
        if (phone == null)
            throw new InvalidOperationException("Điện thoại đã ngắt kết nối. Hãy chọn lại thiết bị USB.");

        var client = Create<IValues>(ValuesClass);
        var clientName = new PropertyKey("204d9f0c-2292-4080-9f42-40664e70f859", 2);
        client.SetStringValue(ref clientName, "Phomax");
        var device = Create<IDevice>(DeviceClass);
        try { device.Open(phone.id, client); }
        catch (COMException error)
        {
            throw new IOException("Windows chưa mở được điện thoại. Hãy kiểm tra cáp, mở khóa điện thoại và chọn Truyền tệp (MTP).", error);
        }
        try
        {
            IContent content;
            IProperties properties;
            device.Content(out content);
            content.Properties(out properties);
            var storageKey = new PropertyKey("8f052d93-abca-4fc5-a5ac-b01df4dbe598", 2);
            string storage = null;
            foreach (string id in Children(content, "DEVICE"))
            {
                IValues values;
                Guid category;
                properties.GetValues(id, IntPtr.Zero, out values);
                if (values.GetGuidValue(ref storageKey, out category) >= 0 && category == StorageCategory)
                {
                    storage = id;
                    break;
                }
            }
            if (storage == null)
                throw new InvalidOperationException("Windows chưa đọc được bộ nhớ điện thoại. Hãy mở khóa và chọn Truyền tệp (MTP).");

            string movies = FindNamedChild(content, properties, storage, "Movies", true);
            if (movies == null)
            {
                IntPtr folderId;
                content.CreateObjectWithPropertiesOnly(ObjectValues(storage, "Movies", FolderType, FolderFormat), out folderId);
                movies = ReadString(folderId);
                if (String.IsNullOrEmpty(movies)) throw new IOException("Windows chưa tạo được thư mục Movies trên điện thoại.");
            }

            string filename = "Phomax-" + Path.GetFileName(source);
            using (var file = File.OpenRead(source))
            {
                string existing = FindNamedChild(content, properties, movies, filename, false);
                if (existing != null)
                {
                    IValues existingValues;
                    ulong size;
                    var sizeKey = new PropertyKey(ObjectProperties, 11);
                    properties.GetValues(existing, IntPtr.Zero, out existingValues);
                    if (existingValues.GetUnsignedLargeIntegerValue(ref sizeKey, out size) >= 0 && size == (ulong)file.Length)
                        return "Movies/" + filename;
                    filename = "Phomax-" + Guid.NewGuid().ToString("N") + ".mp4";
                }
                Copy(content, movies, filename, file);
            }
            return "Movies/" + filename;
        }
        finally { device.Close(); }
    }

    private static IEnumerable<string> Children(IContent content, string parent)
    {
        IObjectIds ids;
        content.EnumObjects(0, parent, IntPtr.Zero, out ids);
        try
        {
            while (true)
            {
                IntPtr pointer;
                uint fetched;
                ids.Next(1, out pointer, out fetched);
                if (fetched == 0) yield break;
                yield return ReadString(pointer);
            }
        }
        finally { Marshal.ReleaseComObject(ids); }
    }

    private static string FindNamedChild(IContent content, IProperties properties, string parent, string name, bool folder)
    {
        var nameKey = new PropertyKey(ObjectProperties, 4);
        var filenameKey = new PropertyKey(ObjectProperties, 12);
        var typeKey = new PropertyKey(ObjectProperties, 7);
        foreach (string id in Children(content, parent))
        {
            IValues values;
            properties.GetValues(id, IntPtr.Zero, out values);
            try
            {
                IntPtr text;
                string candidate = values.GetStringValue(ref filenameKey, out text) >= 0 ? ReadString(text) : null;
                if (String.IsNullOrEmpty(candidate) && values.GetStringValue(ref nameKey, out text) >= 0)
                    candidate = ReadString(text);
                if (!String.Equals(candidate, name, StringComparison.OrdinalIgnoreCase)) continue;
                Guid type;
                if (!folder || (values.GetGuidValue(ref typeKey, out type) >= 0 && type == FolderType))
                    return id;
            }
            finally { Marshal.ReleaseComObject(values); }
        }
        return null;
    }

    private static string ReadString(IntPtr pointer)
    {
        try { return Marshal.PtrToStringUni(pointer); }
        finally { Marshal.FreeCoTaskMem(pointer); }
    }

    private static IValues ObjectValues(string parent, string name, Guid type, Guid format)
    {
        var result = Create<IValues>(ValuesClass);
        var parentKey = new PropertyKey(ObjectProperties, 3);
        var nameKey = new PropertyKey(ObjectProperties, 4);
        var filenameKey = new PropertyKey(ObjectProperties, 12);
        var typeKey = new PropertyKey(ObjectProperties, 7);
        var formatKey = new PropertyKey(ObjectProperties, 6);
        result.SetStringValue(ref parentKey, parent);
        result.SetStringValue(ref nameKey, name);
        result.SetStringValue(ref filenameKey, name);
        result.SetGuidValue(ref typeKey, ref type);
        result.SetGuidValue(ref formatKey, ref format);
        return result;
    }

    private static void Copy(IContent content, string folder, string name, FileStream file)
    {
        var values = ObjectValues(folder, name, VideoType, Mp4Format);
        var sizeKey = new PropertyKey(ObjectProperties, 11);
        values.SetUnsignedLargeIntegerValue(ref sizeKey, (ulong)file.Length);
        IStream stream;
        uint optimal = 0;
        content.CreateObjectWithPropertiesAndData(values, out stream, ref optimal, IntPtr.Zero);
        var buffer = new byte[optimal == 0 ? 65536 : Math.Min(optimal, 1024 * 1024)];
        var written = Marshal.AllocCoTaskMem(sizeof(int));
        try
        {
            int count;
            while ((count = file.Read(buffer, 0, buffer.Length)) > 0)
            {
                stream.Write(buffer, count, written);
                if (Marshal.ReadInt32(written) != count) throw new IOException("Điện thoại chưa nhận đủ dữ liệu video.");
            }
            stream.Commit(0);
        }
        catch
        {
            try { stream.Revert(); } catch (COMException) { }
            throw;
        }
        finally
        {
            Marshal.FreeCoTaskMem(written);
            Marshal.ReleaseComObject(stream);
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PropertyKey
    {
        private Guid format;
        private uint id;
        internal PropertyKey(string format, uint id) { this.format = new Guid(format); this.id = id; }
    }

    [ComImport, Guid("a1567595-4c2f-4574-a6fa-ecef917b9a40"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IDeviceManager
    {
        void GetDevices(IntPtr ids, ref uint count);
        void RefreshDeviceList();
        [PreserveSig] int GetDeviceFriendlyName([MarshalAs(UnmanagedType.LPWStr)] string id,
            [Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder name, ref uint characters);
    }

    [ComImport, Guid("625e2df8-6392-4cf0-9ad1-3cfa5f17775c"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IDevice
    {
        void Open([MarshalAs(UnmanagedType.LPWStr)] string id, IValues client);
        void SendCommand();
        void Content(out IContent content);
        void Capabilities();
        void Cancel();
        [PreserveSig] int Close();
    }

    [ComImport, Guid("6a96ed84-7c73-4480-9938-bf5af477d426"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IContent
    {
        void EnumObjects(uint flags, [MarshalAs(UnmanagedType.LPWStr)] string parent, IntPtr filter, out IObjectIds ids);
        void Properties(out IProperties properties);
        void Transfer();
        void CreateObjectWithPropertiesOnly(IValues values, out IntPtr id);
        void CreateObjectWithPropertiesAndData(IValues values, out IStream stream, ref uint optimal, IntPtr cookie);
    }

    [ComImport, Guid("10ece955-cf41-4728-bfa0-41eedf1bbf19"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IObjectIds
    {
        void Next(uint count, out IntPtr id, out uint fetched);
    }

    [ComImport, Guid("7f6d695c-03df-4439-a809-59266beee3a6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IProperties
    {
        void GetSupportedProperties();
        void GetPropertyAttributes();
        void GetValues([MarshalAs(UnmanagedType.LPWStr)] string id, IntPtr keys, out IValues values);
    }

    [ComImport, Guid("6848f6f2-3155-4f86-b6f5-263eeeab3143"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IValues
    {
        void GetCount();
        void GetAt();
        void SetValue();
        void GetValue();
        void SetStringValue(ref PropertyKey key, [MarshalAs(UnmanagedType.LPWStr)] string value);
        [PreserveSig] int GetStringValue(ref PropertyKey key, out IntPtr value);
        void SetUnsignedIntegerValue();
        void GetUnsignedIntegerValue();
        void SetSignedIntegerValue();
        void GetSignedIntegerValue();
        void SetUnsignedLargeIntegerValue(ref PropertyKey key, ulong value);
        [PreserveSig] int GetUnsignedLargeIntegerValue(ref PropertyKey key, out ulong value);
        void SetSignedLargeIntegerValue();
        void GetSignedLargeIntegerValue();
        void SetFloatValue();
        void GetFloatValue();
        void SetErrorValue();
        void GetErrorValue();
        void SetKeyValue();
        void GetKeyValue();
        void SetBoolValue();
        void GetBoolValue();
        void SetIUnknownValue();
        void GetIUnknownValue();
        void SetGuidValue(ref PropertyKey key, ref Guid value);
        [PreserveSig] int GetGuidValue(ref PropertyKey key, out Guid value);
    }
}
