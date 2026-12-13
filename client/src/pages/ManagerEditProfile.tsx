import { useState, useEffect, useRef } from "react";
import { useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ArrowLeft } from "lucide-react";
import { PasswordInput } from "@/components/PasswordInput";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { useManagerAuth } from "@/_core/hooks/useManagerAuth";

export default function ManagerEditProfile() {
  const [, setLocation] = useLocation();
  const [managerEmail, setManagerEmail] = useState<string>("");
  const [newEmail, setNewEmail] = useState<string>("");
  const [currentPassword, setCurrentPassword] = useState<string>("");
  const [newPassword, setNewPassword] = useState<string>("");
  const [confirmPassword, setConfirmPassword] = useState<string>("");
  const passwordUpdateInFlight = useRef(false);
  const {
    isManagerLogin,
    managerCompanyId,
    managerEmail: authenticatedManagerEmail,
    isLoading: authLoading,
  } = useManagerAuth();
  // Update manager email mutation
  const updateEmailMutation = trpc.managerAuth.updateManagerEmail.useMutation({
    onSuccess: () => {
      toast.success("Email actualizado correctamente");
      localStorage.setItem("managerEmail", newEmail);
      setManagerEmail(newEmail);
      setNewEmail("");
    },
    onError: (error: any) => {
      toast.error(`Error: ${error.message}`);
    },
  });

  // Update manager password mutation
  const updatePasswordMutation = trpc.managerAuth.updateManagerPassword.useMutation({
    onSuccess: () => {
      toast.success("Contraseña actualizada correctamente");
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
    },
    onError: (error: any) => {
      toast.error(`Error: ${error.message}`);
    },
  });

  useEffect(() => {
    if (!authLoading && !isManagerLogin) {
      setLocation("/login");
      return;
    }
    if (isManagerLogin && authenticatedManagerEmail) {
      setManagerEmail(authenticatedManagerEmail);
    }
  }, [authLoading, isManagerLogin, authenticatedManagerEmail, setLocation]);

  const handleUpdateEmail = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!newEmail) {
      toast.error("Por favor ingresa un nuevo email");
      return;
    }

    if (newEmail === managerEmail) {
      toast.error("El nuevo email debe ser diferente al actual");
      return;
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(newEmail)) {
      toast.error("Email inválido");
      return;
    }

    if (!managerCompanyId) {
      toast.error("ID de empresa no disponible");
      return;
    }

    await updateEmailMutation.mutateAsync({
      companyId: managerCompanyId,
      newEmail,
    });
  };

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (updatePasswordMutation.isPending || passwordUpdateInFlight.current) return;

    if (!currentPassword || !newPassword || !confirmPassword) {
      toast.error("Por favor completa todos los campos");
      return;
    }

    if (newPassword.length < 12) {
      toast.error("La nueva contraseña debe tener al menos 12 caracteres");
      return;
    }

    if (newPassword !== confirmPassword) {
      toast.error("Las contraseñas no coinciden");
      return;
    }

    if (newPassword === currentPassword) {
      toast.error("La nueva contraseña debe ser diferente a la actual");
      return;
    }

    if (!managerCompanyId) {
      toast.error("ID de empresa no disponible");
      return;
    }

    passwordUpdateInFlight.current = true;
    try {
      await updatePasswordMutation.mutateAsync({
        companyId: managerCompanyId,
        currentPassword,
        newPassword,
      });
    } catch {
      // onError presents the server message; keep the draft for correction.
    } finally {
      passwordUpdateInFlight.current = false;
    }
  };

  if (authLoading) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-blue-50 to-indigo-100 flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto mb-4"></div>
          <p className="text-gray-600">Cargando...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-50 to-indigo-100">
      {/* Header */}
      <header className="bg-white shadow">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 py-4 flex items-center gap-4">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setLocation("/manager-dashboard")}
            className="flex items-center gap-2"
          >
            <ArrowLeft className="w-4 h-4" />
            Volver
          </Button>
          <h1 className="text-2xl font-bold text-gray-900">Editar Perfil</h1>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {/* Update Email */}
        <Card className="mb-6">
          <CardHeader>
            <CardTitle>Cambiar Email</CardTitle>
            <CardDescription>
              Actualiza tu correo electrónico de acceso
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleUpdateEmail} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Email Actual
                </label>
                <Input
                  type="email"
                  value={managerEmail}
                  disabled
                  className="bg-gray-100"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Nuevo Email
                </label>
                <Input
                  type="email"
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  placeholder="nuevo@email.com"
                  required
                />
              </div>

              <Button
                type="submit"
                disabled={updateEmailMutation.isPending}
                className="w-full"
              >
                {updateEmailMutation.isPending ? "Actualizando..." : "Actualizar Email"}
              </Button>
            </form>
          </CardContent>
        </Card>

        {/* Update Password */}
        <Card>
          <CardHeader>
            <CardTitle>Cambiar Contraseña</CardTitle>
            <CardDescription>
              Actualiza tu contraseña de acceso (mínimo 12 caracteres)
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleUpdatePassword} className="space-y-4">
              <div>
                <label htmlFor="manager-current-password" className="block text-sm font-medium text-gray-700 mb-2">
                  Contraseña Actual
                </label>
                <PasswordInput
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder="••••••••••••"
                  id="manager-current-password"
                  name="currentPassword"
                  autoComplete="current-password"
                  disabled={updatePasswordMutation.isPending}
                  required
                />
              </div>

              <div>
                <label htmlFor="manager-new-password" className="block text-sm font-medium text-gray-700 mb-2">
                  Nueva Contraseña
                </label>
                <PasswordInput
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="••••••••••••"
                  id="manager-new-password"
                  name="newPassword"
                  autoComplete="new-password"
                  disabled={updatePasswordMutation.isPending}
                  required
                  minLength={12}
                />
                <p className="text-xs text-gray-500 mt-1">
                  Mínimo 12 caracteres
                </p>
              </div>

              <div>
                <label htmlFor="manager-confirm-password" className="block text-sm font-medium text-gray-700 mb-2">
                  Confirmar Nueva Contraseña
                </label>
                <PasswordInput
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="••••••••••••"
                  id="manager-confirm-password"
                  name="confirmPassword"
                  autoComplete="new-password"
                  disabled={updatePasswordMutation.isPending}
                  required
                  minLength={12}
                />
              </div>

              <Button
                type="submit"
                disabled={updatePasswordMutation.isPending}
                className="w-full"
              >
                {updatePasswordMutation.isPending ? "Actualizando..." : "Actualizar Contraseña"}
              </Button>
            </form>
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
